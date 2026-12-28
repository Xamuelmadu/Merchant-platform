const mongoose = require("mongoose");

const ShopifyWebhookEventSchema = new mongoose.Schema(
  {
    webhook_id: {
      type: String,
      required: true,
      unique: true,
      index: true
    },

    shop_domain: {
      type: String,
      required: true,
      index: true
    },

    topic: {
      type: String,
      required: true
    },

    status: {
      type: String,
      enum: ["processing", "processed", "failed"],
      default: "processing",
      index: true
    },

    processed_at: {
      type: Date
    },

    error: {
      type: String
    },

    expires_at: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      expires: 0
    }
  },
  {
    timestamps: true
  }
);

module.exports =
  mongoose.models.ShopifyWebhookEvent ||
  mongoose.model("ShopifyWebhookEvent", ShopifyWebhookEventSchema);
