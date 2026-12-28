const mongoose = require("mongoose");

const ShopifyCustomerDataExportSchema = new mongoose.Schema(
  {
    store_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: true,
      index: true
    },

    shop_domain: {
      type: String,
      required: true,
      index: true
    },

    customer_external_id: {
      type: String,
      required: true
    },

    token_hash: {
      type: String,
      required: true,
      unique: true,
      index: true
    },

    export_data: {
      type: mongoose.Schema.Types.Mixed,
      required: true
    },

    expires_at: {
      type: Date,
      required: true
    },

    used_at: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

// MongoDB automatically removes expired exports.
ShopifyCustomerDataExportSchema.index(
  { expires_at: 1 },
  { expireAfterSeconds: 0 }
);

module.exports =
  mongoose.models.ShopifyCustomerDataExport ||
  mongoose.model(
    "ShopifyCustomerDataExport",
    ShopifyCustomerDataExportSchema
  );