
const mongoose = require("mongoose")
const crypto = require("crypto")

const User = require("../models/user")

const AIConversationUsage = require("../models/AIConversationUsage")
const AIConversationSession = require("../models/AIConversationSession")

const FREE_MONTHLY_LIMIT = 50
const SESSION_INACTIVITY_MINUTES = 30
const PAID_PLANS = ["basic", "pro", "premium"]

function createError(message, status, code) {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

function getUtcMonthPeriod(now) {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()

  const periodStart = new Date(Date.UTC(year, month, 1))
  const periodEnd = new Date(Date.UTC(year, month + 1, 1))

  const periodKey = [
    year,
    String(month + 1).padStart(2, "0")
  ].join("-")

  return {
    periodKey,
    periodStart,
    periodEnd
  }
}

async function resolveAIEntitlement(store) {
  if (!store || !store._id || !store.merchant_id) {
    throw createError("Store not found", 404, "STORE_NOT_FOUND")
  }

  if (store.system_locked) {
    throw createError(
      "This store's AI service is currently locked.",
      403,
      "STORE_LOCKED"
    )
  }

  const now = new Date()

  const paidSubscriptionActive =
    PAID_PLANS.includes(String(store.plan || "").toLowerCase()) &&
    store.subscription_status === "active" &&
    store.subscription_renewal &&
    new Date(store.subscription_renewal).getTime() > now.getTime()

  if (paidSubscriptionActive) {
    return {
      type: "paid",
      plan: String(store.plan).toLowerCase()
    }
  }

  const trialUser = await User.exists({
    _id: store.merchant_id,
    trial_status: "active",
    trial_ends_at: { $gt: now }
  })

  if (trialUser) {
    return {
      type: "trial",
      plan: String(store.plan || "free").toLowerCase()
    }
  }

  if (String(store.plan || "").toLowerCase() === "free") {
    return {
      type: "free",
      plan: "free"
    }
  }

  throw createError(
    "Your subscription has expired. Please renew your plan to continue using AI.",
    403,
    "SUBSCRIPTION_REQUIRED"
  )
}

async function reserveAIConversationSession({
  store,
  channel,
  customerExternalId
}) {
  if (!store || !store._id) {
    throw createError("Store is required", 400, "STORE_REQUIRED")
  }

  if (!channel || !customerExternalId) {
    throw createError(
      "Channel and customer external ID are required",
      400,
      "SESSION_CONTEXT_REQUIRED"
    )
  }

  const entitlement = await resolveAIEntitlement(store)

  const now = new Date()
  const expiresAt = new Date(
    now.getTime() + SESSION_INACTIVITY_MINUTES * 60 * 1000
  )

  const { periodKey, periodStart, periodEnd } =
    getUtcMonthPeriod(now)

  const sessionFilter = {
    store_id: store._id,
    channel,
    customer_external_id: String(customerExternalId)
  }

  // Retry duplicate-key races caused by simultaneous first messages.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const mongoSession = await mongoose.startSession()

    let reservationResult

    try {
      await mongoSession.withTransaction(async () => {
        const existingSession = await AIConversationSession.findOne(
          sessionFilter
        ).session(mongoSession)

        // Reuse the current session if it has not been inactive for 30 minutes.
        if (
          existingSession &&
          existingSession.expires_at &&
          new Date(existingSession.expires_at).getTime() > now.getTime()
        ) {
          existingSession.last_activity_at = now
          existingSession.expires_at = expiresAt
          existingSession.entitlement_type = entitlement.type
          existingSession.plan = entitlement.plan

          await existingSession.save({ session: mongoSession })

          reservationResult = {
            session_id: existingSession.session_id,
            entitlement,
            new_session: false,
            usage: null
          }

          return
        }

        let usage = null

        // Only Free-plan sessions consume monthly credits.
        if (entitlement.type === "free") {
          usage = await AIConversationUsage.findOneAndUpdate(
            {
              store_id: store._id,
              period_key: periodKey
            },
            {
              $setOnInsert: {
                period_start: periodStart,
                period_end: periodEnd,
                limit: FREE_MONTHLY_LIMIT
              },
              $inc: {
                used: 1
              }
            },
            {
              new: true,
              upsert: true,
              setDefaultsOnInsert: true,
              session: mongoSession
            }
          )

          if (usage.used > FREE_MONTHLY_LIMIT) {
            throw createError(
              "You have used all 50 free AI conversations for this month. Upgrade your plan to continue.",
              403,
              "AI_CONVERSATION_LIMIT_REACHED"
            )
          }
        }

        const sessionId = crypto.randomUUID()

        const conversationSession =
          await AIConversationSession.findOneAndUpdate(
            sessionFilter,
            {
              $set: {
                session_id: sessionId,
                entitlement_type: entitlement.type,
                plan: entitlement.plan,
                last_activity_at: now,
                expires_at: expiresAt
              }
            },
            {
              new: true,
              upsert: true,
              setDefaultsOnInsert: true,
              session: mongoSession
            }
          )

        reservationResult = {
          session_id: conversationSession.session_id,
          entitlement,
          new_session: true,
          usage: usage
            ? {
                limit: usage.limit,
                used: usage.used,
                remaining: Math.max(0, usage.limit - usage.used),
                period_key: periodKey
              }
            : null
        }
      })

      return reservationResult
    } catch (error) {
      // A concurrent request may win the unique-index insert.
      // Retry so the next transaction can reuse its active session.
      if (
        error.code === 11000 &&
        attempt < 2
      ) {
        continue
      }

      throw error
    } finally {
      await mongoSession.endSession()
    }
  }

  throw createError(
    "Unable to reserve an AI conversation session. Please retry.",
    503,
    "SESSION_RESERVATION_FAILED"
  )
}

module.exports = {
  resolveAIEntitlement,
  reserveAIConversationSession,
  FREE_MONTHLY_LIMIT,
  SESSION_INACTIVITY_MINUTES
}
