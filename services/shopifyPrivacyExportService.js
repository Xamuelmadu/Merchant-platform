const crypto = require("crypto");
const { Resend } = require("resend");

const ShopifyCustomerDataExport = require(
  "../models/shopifyCustomerDataExport"
);

const resend = new Resend(process.env.RESEND_API_KEY);

const EXPORT_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

function hashToken(token) {
  return crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");
}

function escapeHtml(value) {
  return String(value || "").replace(
    /[&<>"']/g,
    character => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]
  );
}

async function createCustomerDataExport({
  store,
  customerId,
  exportData,
  merchantEmail
}) {
  if (!process.env.RESEND_API_KEY) {
    throw new Error("RESEND_API_KEY is not configured");
  }

  if (!merchantEmail) {
    throw new Error("Merchant email address is unavailable");
  }

  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + EXPORT_EXPIRY_MS);

  await ShopifyCustomerDataExport.create({
    store_id: store._id,
    shop_domain: store.shopify.shop_domain,
    customer_external_id: String(customerId),
    token_hash: hashToken(token),
    export_data: exportData,
    expires_at: expiresAt
  });

  const baseUrl = (
    process.env.SHOPIFY_PRIVACY_EXPORT_BASE_URL ||
    "https://merchant-platform-production.up.railway.app"
  ).replace(/\/+$/, "");

  const downloadUrl =
    `${baseUrl}/privacy/shopify/customer-data/${token}`;

  const shopDomain = escapeHtml(store.shopify.shop_domain);

  const { error } = await resend.emails.send({
    from:
      process.env.EMAIL_FROM ||
      "AI Commerce <onboarding@resend.dev>",

    to: [merchantEmail],

    subject: "Shopify customer data export is ready",

    html: `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:30px">
        <h2>Customer data export ready</h2>

        <p>
          Shopify has submitted a customer data request
          for your connected store:
          <strong>${shopDomain}</strong>.
        </p>

        <p>
          The requested customer data export is ready.
          Use the secure link below to download it.
        </p>

        <p style="margin:30px 0">
          <a
            href="${downloadUrl}"
            style="background:#111;color:#fff;padding:14px 22px;text-decoration:none;border-radius:6px"
          >
            Download customer data
          </a>
        </p>

        <p>
          This link expires in seven days and can only be used once.
        </p>

        <p>
          If you did not expect this request, review it with your
          store administrator.
        </p>
      </div>
    `,

    text: [
      "Shopify customer data export ready.",
      `Store: ${store.shopify.shop_domain}`,
      `Download: ${downloadUrl}`,
      "This link expires in seven days and can only be used once."
    ].join("\n\n")
  });

  if (error) {
    throw new Error(
      error.message || "Unable to send customer data export email"
    );
  }

  return {
    expiresAt,
    emailSent: true
  };
}

module.exports = {
  hashToken,
  createCustomerDataExport
};