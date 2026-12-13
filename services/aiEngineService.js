
const axios = require("axios")

/*
--------------------------------
AI ENGINE SERVICE
--------------------------------

The merchant platform is the trusted
gateway between commerce channels and
the AI Commerce Engine.

Required environment variables:

AI_ENGINE_URL
AI_ENGINE_SECRET

The merchant platform supplies the
trusted session ID and entitlement.
The customer/client must never supply
or override these values.
--------------------------------
*/

async function sendConversationToEngine({
  store,
  channel,
  customer,
  message,
  session_id,
  ai_entitlement
}) {
  if (!store) {
    throw new Error("Store is required")
  }

  if (!channel) {
    throw new Error("Channel is required")
  }

  if (!customer?.external_id) {
    throw new Error("Customer external_id is required")
  }

  if (!message?.trim()) {
    throw new Error("Message is required")
  }

  if (!session_id) {
    throw new Error("AI conversation session ID is required")
  }

  if (
    !ai_entitlement ||
    !["free", "trial", "paid"].includes(ai_entitlement.type)
  ) {
    throw new Error("A valid AI entitlement is required")
  }

  const engineUrl = process.env.AI_ENGINE_URL
  const engineSecret = process.env.AI_ENGINE_SECRET

  if (!engineUrl) {
    throw new Error("AI_ENGINE_URL is not configured")
  }

  if (!engineSecret) {
    throw new Error("AI_ENGINE_SECRET is not configured")
  }

  const normalizedEngineUrl = engineUrl.replace(/\/+$/, "")

  const response = await axios.post(
    `${normalizedEngineUrl}/conversation`,
    {
      store,
      channel,
      customer,
      message: message.trim(),

      // Trusted session reservation from the merchant platform.
      session_id,

      // Trusted entitlement resolved by the merchant platform.
      ai_entitlement
    },
    {
      timeout: 30000,
      headers: {
        "Content-Type": "application/json",
        "x-ai-engine-secret": engineSecret
      }
    }
  )

  return response.data
}

module.exports = {
  sendConversationToEngine
}
