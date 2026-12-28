const crypto = require("crypto");

const Store = require("../models/store");
const Product = require("../models/product");
const Customer = require("../models/customer");
const Order = require("../models/order");
const User = require("../models/user");

const AIConversationSession = require(
  "../models/AIConversationSession"
);

const ShopifyWebhookEvent = require(
  "../models/shopifyWebhookEvent"
);

const ShopifyAuthHandoff = require(
  "../models/shopifyAuthHandoff"
);

const ShopifyPendingInstallation = require(
  "../models/shopifyPendingInstallation"
);

const ShopifyCustomerDataExport = require(
  "../models/shopifyCustomerDataExport"
);

const {
  hashToken,
  createCustomerDataExport
} = require("../services/shopifyPrivacyExportService");


/*
========================================
SHOPIFY WEBHOOK SIGNATURE VERIFICATION
========================================
*/

function verifyShopifyWebhook(req) {
  const secret = process.env.SHOPIFY_API_SECRET;
  const signature = req.headers["x-shopify-hmac-sha256"];

  if (!secret || !signature || !Buffer.isBuffer(req.body)) {
    return false;
  }

  const digest = crypto
    .createHmac("sha256", secret)
    .update(req.body)
    .digest("base64");

  const received = Buffer.from(String(signature));
  const expected = Buffer.from(digest);

  return (
    received.length === expected.length &&
    crypto.timingSafeEqual(received, expected)
  );
}


/*
========================================
NORMALIZE SHOP DOMAIN
========================================
*/

function normalizeShopDomain(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
}


/*
========================================
FIND SHOPIFY STORE
========================================
*/

async function findShopifyStore(shopDomain) {
  return Store.findOne({
    "shopify.shop_domain": shopDomain
  });
}


/*
========================================
SHOPIFY AUTH CLEANUP
========================================
*/

async function cleanupShopifyAuthentication(shopDomain, shopId) {
  const normalizedDomain = normalizeShopDomain(shopDomain);
  const conditions = [];

  if (normalizedDomain) {
    conditions.push({
      shop_domain: normalizedDomain
    });
  }

  if (shopId) {
    conditions.push({
      shop_id: String(shopId)
    });
  }

  if (!conditions.length) {
    return;
  }

  await Promise.all([
    ShopifyAuthHandoff.deleteMany({
      $or: conditions
    }),

    ShopifyPendingInstallation.deleteMany({
      $or: conditions
    })
  ]);
}


/*
========================================
PRODUCT UPSERT
========================================
*/

async function upsertShopifyWebhookProduct(store, product) {
  if (!product?.id) {
    throw new Error("Shopify product ID is missing");
  }

  const variants = Array.isArray(product.variants)
    ? product.variants.map(variant => {
        const attributes = {};

        if (variant.option1) attributes.Option1 = variant.option1;
        if (variant.option2) attributes.Option2 = variant.option2;
        if (variant.option3) attributes.Option3 = variant.option3;

        const stock = Number(variant.inventory_quantity || 0);

        return {
          external_id: String(variant.id),
          title: variant.title || "",
          sku: variant.sku || "",
          price: Number(variant.price || 0),
          stock,

          available:
            typeof variant.available === "boolean"
              ? variant.available
              : stock > 0,

          attributes
        };
      })
    : [];

  const firstVariant = product.variants?.[0] || {};

  const images = Array.isArray(product.images)
    ? product.images
        .map(image => image?.src)
        .filter(Boolean)
    : [];

  const price = Number(firstVariant.price || 0);

  const stock = variants.reduce(
    (total, variant) => total + variant.stock,
    0
  );

  const shopDomain = normalizeShopDomain(
    store.shopify?.shop_domain
  );

  const productUrl =
    product.handle && shopDomain
      ? `https://${shopDomain}/products/${product.handle}`
      : "";

  await Product.findOneAndUpdate(
    {
      store_id: store._id,
      source: "shopify",
      external_id: String(product.id)
    },
    {
      $set: {
        store_id: store._id,
        external_id: String(product.id),
        name: product.title || "",
        description: product.body_html || "",
        price,
        currency: store.currency || "USD",
        stock,
        images,
        product_url: productUrl,
        variants,
        source: "shopify"
      }
    },
    {
      upsert: true,
      new: true,
      setDefaultsOnInsert: true,
      runValidators: true
    }
  );

  store.platform_last_sync = new Date();

  if (store.shopify) {
    store.shopify.last_product_sync = new Date();
  }

  await store.save();
}


/*
========================================
PRODUCT DELETION
========================================
*/

async function deleteShopifyWebhookProduct(store, product) {
  if (!product?.id) {
    throw new Error("Shopify product ID is missing");
  }

  await Product.deleteOne({
    store_id: store._id,
    source: "shopify",
    external_id: String(product.id)
  });
}


/*
========================================
APP UNINSTALL
========================================
*/

async function handleShopifyUninstall(store) {
  if (!store) return;

  const shopDomain = normalizeShopDomain(
    store.shopify?.shop_domain
  );

  const shopId = store.shopify?.shop_id
    ? String(store.shopify.shop_id)
    : "";

  await cleanupShopifyAuthentication(
    shopDomain,
    shopId
  );

  store.shopify = {
    ...(store.shopify?.toObject
      ? store.shopify.toObject()
      : store.shopify || {}),

    access_token: "",
    connected: false
  };

  if (store.platform === "shopify") {
    store.platform_connected = false;
    store.platform_connection_status = "disconnected";
    store.platform_sync_error = undefined;
  }

  await store.save();
}


/*
========================================
CUSTOMER REDACTION
========================================
*/

async function handleCustomerRedaction(store, payload) {
  const customerId = payload?.customer?.id;

  if (!customerId) {
    throw new Error(
      "Customer ID missing from redaction payload"
    );
  }

  const externalCustomerId = String(customerId);

  await Promise.all([
    Customer.deleteOne({
      store_id: store._id,
      source: "shopify",
      external_id: externalCustomerId
    }),

    AIConversationSession.deleteMany({
      store_id: store._id,
      channel: "shopify",
      customer_external_id: externalCustomerId
    }),

    Order.updateMany(
      {
        store_id: store._id,
        source: "shopify",
        external_customer_id: externalCustomerId
      },
      {
        $set: {
          customer_name: "",
          customer_email: "",
          customer_phone: "",
          customer_address: "",
          external_customer_id: ""
        },
        $unset: {
          customer_id: 1
        }
      }
    ),

    // Invalidate any outstanding customer exports.
    ShopifyCustomerDataExport.deleteMany({
      store_id: store._id,
      customer_external_id: externalCustomerId
    })
  ]);
}


/*
========================================
SHOP REDACTION
========================================
*/

async function handleShopRedaction(store) {
  if (!store) return;

  const storeId = store._id;

  const shopDomain = normalizeShopDomain(
    store.shopify?.shop_domain
  );

  const shopId = store.shopify?.shop_id
    ? String(store.shopify.shop_id)
    : "";

  await Promise.all([
    Product.deleteMany({
      store_id: storeId,
      source: "shopify"
    }),

    Customer.deleteMany({
      store_id: storeId,
      source: "shopify"
    }),

    Order.deleteMany({
      store_id: storeId,
      source: "shopify"
    }),

    AIConversationSession.deleteMany({
      store_id: storeId,
      channel: "shopify"
    }),

    ShopifyCustomerDataExport.deleteMany({
      store_id: storeId
    }),

    cleanupShopifyAuthentication(
      shopDomain,
      shopId
    )
  ]);

  store.shopify = {
    ...(store.shopify?.toObject
      ? store.shopify.toObject()
      : store.shopify || {}),

    access_token: "",
    shop_id: "",
    shop_domain: "",
    connected: false
  };

  if (store.platform === "shopify") {
    store.platform_connected = false;
    store.platform_connection_status = "disconnected";
    store.platform_sync_error = undefined;
  }

  await store.save();
}


/*
========================================
CUSTOMER DATA REQUEST
========================================
*/

async function handleCustomerDataRequest(store, payload) {
  const customerId = payload?.customer?.id;

  if (!customerId) {
    throw new Error(
      "Customer ID missing from Shopify data request"
    );
  }

  if (!store?._id || !store?.shopify?.shop_domain) {
    throw new Error(
      "Shopify store information is incomplete"
    );
  }

  const externalCustomerId = String(customerId);

  const requestedOrderIds = Array.isArray(payload.orders_requested)
    ? payload.orders_requested.map(String)
    : [];

  const [customer, orders, merchant] = await Promise.all([
    Customer.findOne({
      store_id: store._id,
      source: "shopify",
      external_id: externalCustomerId
    }).lean(),

    requestedOrderIds.length
      ? Order.find({
          store_id: store._id,
          source: "shopify",
          external_customer_id: externalCustomerId,
          external_id: {
            $in: requestedOrderIds
          }
        })
          .select(
            "external_id order_number customer_name customer_email customer_phone customer_address items subtotal total_price currency payment_status order_status ordered_at fulfilled_at cancelled_at created_at"
          )
          .lean()
      : Promise.resolve([]),

    User.findById(store.merchant_id)
      .select("name email")
      .lean()
  ]);

  if (!merchant?.email) {
    throw new Error(
      "Shopify store owner email could not be found"
    );
  }

  const exportData = {
    export_type: "shopify_customer_data_request",
    generated_at: new Date().toISOString(),

    shop: {
      domain: store.shopify.shop_domain,
      name: store.store_name
    },

    customer: {
      external_id: externalCustomerId,

      name: customer?.name || "",

      email:
        customer?.email ||
        payload.customer.email ||
        "",

      phone:
        customer?.phone ||
        payload.customer.phone ||
        "",

      first_seen: customer?.first_seen || null,
      last_seen: customer?.last_seen || null,
      total_orders: customer?.total_orders || 0,
      total_spent: customer?.total_spent || 0,
      tags: customer?.tags || []
    },

    orders: orders.map(order => ({
      order_id: order.external_id,
      order_number: order.order_number,

      customer: {
        name: order.customer_name,
        email: order.customer_email,
        phone: order.customer_phone,
        address: order.customer_address
      },

      items: order.items || [],

      subtotal: order.subtotal,
      total_price: order.total_price,
      currency: order.currency,

      payment_status: order.payment_status,
      order_status: order.order_status,

      ordered_at: order.ordered_at,
      fulfilled_at: order.fulfilled_at,
      cancelled_at: order.cancelled_at,
      created_at: order.created_at
    }))
  };

  const result = await createCustomerDataExport({
    store,
    customerId: externalCustomerId,
    exportData,
    merchantEmail: merchant.email
  });

  console.info("Shopify customer data export delivered", {
    shop: store.shopify.shop_domain,
    customer_id: externalCustomerId,
    requested_orders: requestedOrderIds.length,
    exported_orders: orders.length,
    merchant_email_notified: true,
    expires_at: result.expiresAt
  });
}


/*
========================================
DOWNLOAD CUSTOMER DATA EXPORT
========================================
*/

async function downloadShopifyCustomerData(req, res) {
  try {
    const token = String(req.params.token || "");

    if (!/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(404).json({
        success: false,
        error: "Export not found or expired"
      });
    }

    const exportRecord =
      await ShopifyCustomerDataExport.findOneAndUpdate(
        {
          token_hash: hashToken(token),
          used_at: null,
          expires_at: {
            $gt: new Date()
          }
        },
        {
          $set: {
            used_at: new Date()
          }
        },
        {
          new: true
        }
      ).lean();

    if (!exportRecord) {
      return res.status(404).json({
        success: false,
        error: "Export not found, expired or already downloaded"
      });
    }

    const filename =
      `shopify-customer-data-${Date.now()}.json`;

    res.set({
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff"
    });

    return res.status(200).send(
      JSON.stringify(exportRecord.export_data, null, 2)
    );

  } catch (error) {
    console.error("Shopify customer export download failed:", {
      message: error.message
    });

    return res.status(500).json({
      success: false,
      error: "Unable to download customer export"
    });
  }
}


/*
========================================
SHOPIFY WEBHOOK CONTROLLER
========================================
*/

async function shopifyWebhook(req, res) {
  let eventRecord = null;

  try {
    // 1. Verify Shopify HMAC.

    if (!verifyShopifyWebhook(req)) {
      return res.status(401).json({
        success: false,
        error: "Invalid Shopify webhook signature"
      });
    }

    // 2. Read headers and raw payload.

    const shopDomain = normalizeShopDomain(
      req.headers["x-shopify-shop-domain"]
    );

    const topic = String(
      req.headers["x-shopify-topic"] || ""
    ).toLowerCase();

    const webhookId = String(
      req.headers["x-shopify-webhook-id"] || ""
    );

    if (!shopDomain || !topic || !webhookId) {
      return res.status(400).json({
        success: false,
        error: "Required Shopify webhook headers are missing"
      });
    }

    let payload;

    try {
      payload = JSON.parse(req.body.toString("utf8"));
    } catch {
      return res.status(400).json({
        success: false,
        error: "Invalid Shopify webhook JSON"
      });
    }

    // 3. Claim webhook delivery ID.

    try {
      eventRecord = await ShopifyWebhookEvent.create({
        webhook_id: webhookId,
        shop_domain: shopDomain,
        topic,
        status: "processing"
      });

    } catch (error) {
      if (error.code !== 11000) {
        throw error;
      }

      const existingEvent = await ShopifyWebhookEvent.findOne({
        webhook_id: webhookId
      });

      if (existingEvent?.status === "failed") {
        eventRecord = await ShopifyWebhookEvent.findOneAndUpdate(
          {
            webhook_id: webhookId,
            status: "failed"
          },
          {
            $set: {
              status: "processing"
            },
            $unset: {
              error: 1,
              processed_at: 1
            }
          },
          {
            new: true
          }
        );

        if (!eventRecord) {
          return res.status(200).json({
            success: true,
            received: true,
            duplicate: true
          });
        }

      } else {
        return res.status(200).json({
          success: true,
          received: true,
          duplicate: true
        });
      }
    }

    // 4. Find store.

    const store = await findShopifyStore(shopDomain);

    if (!store) {
      eventRecord.status = "processed";
      eventRecord.processed_at = new Date();

      await eventRecord.save();

      return res.status(200).json({
        success: true,
        received: true,
        processed: false,
        reason: "No matching Shopify store"
      });
    }

    // 5. Process topic.

    switch (topic) {
      case "products/create":
      case "products/update":
        await upsertShopifyWebhookProduct(store, payload);
        break;

      case "products/delete":
        await deleteShopifyWebhookProduct(store, payload);
        break;

      case "app/uninstalled":
        await handleShopifyUninstall(store);
        break;

      case "customers/data_request":
        await handleCustomerDataRequest(store, payload);
        break;

      case "customers/redact":
        await handleCustomerRedaction(store, payload);
        break;

      case "shop/redact":
        await handleShopRedaction(store);
        break;

      default:
        console.info("Shopify webhook topic received but not handled", {
          topic,
          shopDomain
        });
    }

    // 6. Mark delivery processed.

    eventRecord.status = "processed";
    eventRecord.processed_at = new Date();
    eventRecord.error = undefined;

    await eventRecord.save();

    return res.status(200).json({
      success: true,
      received: true,
      processed: true,
      topic
    });

  } catch (error) {
    console.error("Shopify webhook processing error:", {
      message: error.message,
      webhook_id: req.headers["x-shopify-webhook-id"],
      topic: req.headers["x-shopify-topic"]
    });

    if (eventRecord) {
      try {
        eventRecord.status = "failed";

        eventRecord.error = String(
          error.message || "Processing failed"
        ).slice(0, 1000);

        await eventRecord.save();

      } catch (saveError) {
        console.error(
          "Unable to update Shopify webhook event:",
          saveError.message
        );
      }
    }

    return res.status(500).json({
      success: false,
      error: "Shopify webhook processing failed"
    });
  }
}


/*
========================================
EXPORTS
========================================
*/

module.exports = {
  shopifyWebhook,
  downloadShopifyCustomerData
};