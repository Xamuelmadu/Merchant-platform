
const mongoose = require("mongoose")

const AIConversationSessionSchema = new mongoose.Schema(
  {
    store_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true
    },

    channel: {
      type: String,
      required: true
    },

    customer_external_id: {
      type: String,
      required: true
    },

    session_id: {
      type: String,
      required: true,
      index: true
    },

    entitlement_type: {
      type: String,
      enum: ["free", "trial", "paid"],
      required: true
    },

    plan: {
      type: String,
      default: "free"
    },

    last_activity_at: {
      type: Date,
      required: true
    },

    expires_at: {
      type: Date,
      required: true,
      index: true
    }
  },
  {
    timestamps: true
  }
)

AIConversationSessionSchema.index(
  {
    store_id: 1,
    channel: 1,
    customer_external_id: 1
  },
  {
    unique: true
  }
)

module.exports =
  mongoose.models.AIConversationSession ||
  mongoose.model("AIConversationSession", AIConversationSessionSchema)
