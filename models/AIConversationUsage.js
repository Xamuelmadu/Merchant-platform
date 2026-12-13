
const mongoose = require("mongoose")

const AIConversationUsageSchema = new mongoose.Schema(
  {
    store_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true,
      index: true
    },

    period_key: {
      type: String,
      required: true
    },

    period_start: {
      type: Date,
      required: true
    },

    period_end: {
      type: Date,
      required: true
    },

    limit: {
      type: Number,
      default: 50,
      required: true
    },

    used: {
      type: Number,
      default: 0,
      min: 0,
      required: true
    }
  },
  {
    timestamps: true
  }
)

AIConversationUsageSchema.index(
  { store_id: 1, period_key: 1 },
  { unique: true }
)

module.exports =
  mongoose.models.AIConversationUsage ||
  mongoose.model("AIConversationUsage", AIConversationUsageSchema)
