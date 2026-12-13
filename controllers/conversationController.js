
const Store = require("../models/store")

const {
  sendConversationToEngine
} = require("../services/aiEngineService")

const {
  reserveAIConversationSession
} = require("../services/aiConversationSessionService")

const SUPPORTED_CHANNELS = [
  "shopify",
  "woocommerce",
  "custom"
]

/*
================================
CONVERSATION ERROR HANDLER
================================
*/

function handleConversationError(res, error, logLabel) {
  console.error(logLabel, error.message)

  // Entitlement, reservation and application errors.
  if (error.status) {
    return res.status(error.status).json({
      success: false,
      error: error.message,
      ...(error.code ? { code: error.code } : {})
    })
  }

  // Preserve AI Engine HTTP errors and their error codes.
  const engineStatus = error.response?.status

  if (engineStatus) {
    return res.status(engineStatus).json({
      success: false,
      error:
        error.response?.data?.error ||
        "AI engine request failed",
      ...(error.response?.data?.code
        ? { code: error.response.data.code }
        : {})
    })
  }

  return res.status(500).json({
    success: false,
    error: "Unable to process conversation"
  })
}

/*
================================
PROCESS CONVERSATION
================================

Shared implementation for authenticated
merchant and storefront customer requests.

The merchant platform is responsible for
resolving entitlement and reserving sessions.
================================
*/

async function processConversation({
  store,
  channel,
  customer,
  message
}) {
  const customerExternalId = String(customer.external_id)

  // Reserve or reuse the customer's active session.
  const reservation = await reserveAIConversationSession({
    store,
    channel,
    customerExternalId
  })

  // Send trusted session and entitlement information
  // to the AI Engine.
  const result = await sendConversationToEngine({
    store: store.toObject(),

    channel,

    customer: {
      external_id: customerExternalId,
      name: customer.name || null,
      email: customer.email || null,
      phone: customer.phone || null
    },

    message: message.trim(),

    session_id: reservation.session_id,

    ai_entitlement: reservation.entitlement
  })

  return {
    ...result,

    // Return the trusted session ID to the caller.
    session_id: reservation.session_id,

    // Include usage information when a new Free session
    // consumes a monthly conversation allowance.
    ...(reservation.usage
      ? {
          ai_usage: reservation.usage
        }
      : {})
  }
}

/*
================================
AUTHENTICATED CONVERSATION
================================

Used by:
- Shopify
- WooCommerce
- Custom channels
- Merchant platform
================================
*/

async function handleConversation(req, res) {
  try {
    const {
      store_id,
      channel,
      customer,
      message
    } = req.body

    /*
    --------------------------------
    VALIDATION
    --------------------------------
    */

    if (!store_id) {
      return res.status(400).json({
        success: false,
        error: "store_id is required"
      })
    }

    if (!channel) {
      return res.status(400).json({
        success: false,
        error: "channel is required"
      })
    }

    if (!SUPPORTED_CHANNELS.includes(channel)) {
      return res.status(400).json({
        success: false,
        error: "Unsupported channel"
      })
    }

    if (!customer?.external_id) {
      return res.status(400).json({
        success: false,
        error: "customer.external_id is required"
      })
    }

    if (
      typeof message !== "string" ||
      !message.trim()
    ) {
      return res.status(400).json({
        success: false,
        error: "message is required"
      })
    }

    /*
    --------------------------------
    LOAD MERCHANT STORE
    --------------------------------
    */

    const store = await Store.findOne({
      _id: store_id,
      merchant_id: req.user.id
    })

    if (!store) {
      return res.status(404).json({
        success: false,
        error: "Store not found"
      })
    }

    /*
    --------------------------------
    CHANNEL VALIDATION
    --------------------------------
    */

    if (
      channel === "shopify" &&
      (
        store.platform !== "shopify" ||
        !store.platform_connected ||
        !store.shopify?.connected
      )
    ) {
      return res.status(400).json({
        success: false,
        error: "Shopify store is not connected"
      })
    }

    if (
      channel === "woocommerce" &&
      (
        store.platform !== "woocommerce" ||
        !store.platform_connected ||
        !store.woocommerce?.connected
      )
    ) {
      return res.status(400).json({
        success: false,
        error: "WooCommerce store is not connected"
      })
    }

    /*
    --------------------------------
    SESSION RESERVATION + AI REQUEST
    --------------------------------
    */

    const result = await processConversation({
      store,
      channel,
      customer,
      message
    })

    /*
    --------------------------------
    RESPONSE
    --------------------------------
    */

    return res.status(200).json({
      success: true,
      ...result
    })

  } catch (error) {
    return handleConversationError(
      res,
      error,
      "Conversation controller error:"
    )
  }
}

/*
================================
CUSTOMER CONVERSATION
================================

Used by the storefront/App Proxy
where the store has already been
resolved into req.conversationContext.

This does NOT require req.user.
================================
*/

async function handleCustomerConversation(req, res) {
  try {
    const {
      customer,
      message
    } = req.body

    /*
    --------------------------------
    CONVERSATION CONTEXT
    --------------------------------
    */

    const {
      storeId,
      channel
    } = req.conversationContext || {}

    /*
    --------------------------------
    VALIDATION
    --------------------------------
    */

    if (!storeId) {
      return res.status(400).json({
        success: false,
        error: "Conversation store context is missing"
      })
    }

    if (!channel) {
      return res.status(400).json({
        success: false,
        error: "Conversation channel is missing"
      })
    }

    if (!SUPPORTED_CHANNELS.includes(channel)) {
      return res.status(400).json({
        success: false,
        error: "Unsupported conversation channel"
      })
    }

    if (!customer?.external_id) {
      return res.status(400).json({
        success: false,
        error: "customer.external_id is required"
      })
    }

    if (
      typeof message !== "string" ||
      !message.trim()
    ) {
      return res.status(400).json({
        success: false,
        error: "message is required"
      })
    }

    /*
    --------------------------------
    LOAD CONNECTED STORE
    --------------------------------
    */

    const store = await Store.findOne({
      _id: storeId,
      platform: channel,
      platform_connected: true
    })

    if (!store) {
      return res.status(404).json({
        success: false,
        error: "Connected store not found"
      })
    }

    /*
    --------------------------------
    CHANNEL-SPECIFIC CONNECTION
    --------------------------------
    */

    if (
      channel === "shopify" &&
      !store.shopify?.connected
    ) {
      return res.status(400).json({
        success: false,
        error: "Shopify store is not connected"
      })
    }

    if (
      channel === "woocommerce" &&
      !store.woocommerce?.connected
    ) {
      return res.status(400).json({
        success: false,
        error: "WooCommerce store is not connected"
      })
    }

    /*
    --------------------------------
    SESSION RESERVATION + AI REQUEST
    --------------------------------
    */

    const result = await processConversation({
      store,
      channel,
      customer,
      message
    })

    /*
    --------------------------------
    RESPONSE
    --------------------------------
    */

    return res.status(200).json({
      success: true,
      ...result
    })

  } catch (error) {
    return handleConversationError(
      res,
      error,
      "Customer conversation error:"
    )
  }
}

/*
================================
EXPORTS
================================
*/

module.exports = {
  handleConversation,
  handleCustomerConversation
}
