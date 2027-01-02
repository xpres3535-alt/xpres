
const express = require("express");
const cors = require("cors");
const crypto = require("crypto");

const { Pool } = require("pg");
const app = express();
const PORT = process.env.PORT || 10000;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});
const DATAMART_API_URL = "https://api.datamartgh.shop/api/developer";

const DATAMART_API_KEY = process.env.DATAMART_API_KEY;
const DATAMART_PURCHASES_ENABLED =
  String(process.env.DATAMART_PURCHASES_ENABLED || "").toLowerCase() === "true";
async function setupDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payments (
      reference TEXT PRIMARY KEY,
      phone VARCHAR(20) NOT NULL,
      network VARCHAR(30) NOT NULL,
      bundle VARCHAR(20) NOT NULL,
      customer_type VARCHAR(30) DEFAULT 'direct',
      agent_id TEXT,
      amount NUMERIC(12,2) NOT NULL,
      currency VARCHAR(10) DEFAULT 'GHS',
      status VARCHAR(30) DEFAULT 'pending',
      paid_at TIMESTAMPTZ,
      metadata JSONB,
      delivery_status VARCHAR(30) DEFAULT 'not_started',
datamart_reference TEXT,
datamart_response JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
await pool.query(`
  ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(30) DEFAULT 'not_started',
  ADD COLUMN IF NOT EXISTS datamart_reference TEXT,
  ADD COLUMN IF NOT EXISTS datamart_response JSONB,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_note TEXT
`);
  console.log("XPRES payments table is ready");
console.log("XPRES DataMart delivery columns are ready");
}
app.use(cors());
app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = Buffer.from(buf);
  }
}));

// Check that the server is running
app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "XPRES Paystack API is running"
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    service: "XPRES",
    status: "online"
  });
});

// Ghana phone number validation
function validPhone(phone) {
  return /^0[235][0-9]{8}$/.test(phone);
}
// Simple phone verification — no external API required
app.post("/api/datamart/verify-number", (req, res) => {
  const { phoneNumber } = req.body;

  if (!validPhone(String(phoneNumber || ""))) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid Ghanaian phone number"
    });
  }

  return res.json({
    success: true,
    verified: true,
    message: "Phone number verified"
  });
});


// Generate a unique reference and email alias
function createPaymentIdentity(phone) {
  const reference =
    "XPR-" + Date.now() + "-" +
    crypto.randomBytes(4).toString("hex").toUpperCase();

  const email =
    `${phone}.${reference.toLowerCase()}@payments.xpresgh.com`;

  return { reference, email };
}

// Initialize Paystack payment
app.post("/api/payments/initialize", async (req, res) => {
  try {
    const secret = process.env.PAYSTACK_SECRET_KEY;

    if (!secret || !secret.startsWith("sk_live_")) {
      return res.status(500).json({
        success: false,
        message: "Paystack Live Secret Key is not configured"
      });
    }

    
    const {
      phone,
      network,
      bundle,
      customerType,
      agentId
    } = req.body;

    if (!validPhone(String(phone || ""))) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid Ghana phone number"
      });
    }

    const prices = {
      MTN: {
        "1GB": 5.30,
        "2GB": 10.50,
        "3GB": 15.00,
        "4GB": 19.30,
        "5GB": 24.50,
        "6GB": 26.80,
        "8GB": 36.80,
        "10GB": 44.80,
        "15GB": 63.50,
        "20GB": 83.80,
        "25GB": 99.50,
        "30GB": 121.50,
        "40GB": 163.50,
        "50GB": 203.50
      },
      AIRTELTIGO: {
        "1GB": 5.30,
        "2GB": 10.50,
        "3GB": 15.00,
        "4GB": 19.30,
        "5GB": 24.50,
        "6GB": 26.80,
        "8GB": 36.80,
        "10GB": 44.80,
        "15GB": 63.50,
        "20GB": 83.80,
        "25GB": 99.50,
        "30GB": 121.50,
        "40GB": 163.50,
        "50GB": 203.50
      },
      TELECEL: {
        "10GB": 40,
        "15GB": 69,
        "20GB": 80,
        "25GB": 110
      }
    };

    const selectedNetwork = String(network).toUpperCase();
    const selectedBundle = String(bundle).toUpperCase();

    const price = prices[selectedNetwork]?.[selectedBundle];

    if (!price) {
      return res.status(400).json({
        success: false,
        message: "Invalid network or bundle"
      });
    }

    const { reference, email } =
      createPaymentIdentity(phone);
    await pool.query(
  `INSERT INTO payments
   (reference, phone, network, bundle, customer_type, agent_id, amount, status, metadata)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [
    reference,
    phone,
    network,
    bundle,
    customerType || "direct",
    agentId || null,
    price,
    "pending",
    JSON.stringify({
      platform: "XPRES"
    })
  ]
);

  const paymentData = {
  email,
  amount: Math.round(price * 100),
  currency: "GHS",
  reference,
  callback_url: req.body.callback_url,
  channels: ["mobile_money"],
  metadata: {
    platform: "XPRES",
    customer_phone: phone,
    network,
    bundle,
    customer_type: customerType || "direct",
    agent_id: agentId || null
  }
};

const response = await fetch(
  "https://api.paystack.co/transaction/initialize",
  {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(paymentData)
  }
);

const result = await response.json();

if (!response.ok || !result.status || !result.data?.authorization_url) {
  throw new Error(result.message || "Could not initialize Paystack Checkout");
}

return res.json({
  success: true,
  reference,
  authorization_url: result.data.authorization_url
});
  

  

  } catch (error) {
    console.error("Payment initialization error:", error);

    return res.status(500).json({
      success: false,
      message: "Payment initialization failed"
    });
  }
});

// Verify a transaction directly with Paystack
async function verifyPaystackTransaction(reference) {
  const secret = process.env.PAYSTACK_SECRET_KEY;

  const response = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    {
      headers: {
        Authorization: `Bearer ${secret}`
      }
    }
  );

  const result = await response.json();

  if (!response.ok || !result.status) {
    throw new Error("Paystack verification failed");
  }

  return result.data;
}
// Submit a data purchase to DataMart
async function purchaseDataMartOrder(order) {
  if (!DATAMART_PURCHASES_ENABLED) {
    throw new Error("Automatic DataMart purchases are disabled.");
  }

  if (!DATAMART_API_KEY) {
    throw new Error("DataMart API key is missing");
  }

  const response = await fetch(
    `${DATAMART_API_URL}/purchase`,
    {
      method: "POST",
      headers: {
        "X-API-Key": DATAMART_API_KEY,
        "Content-Type": "application/json",
        "X-Idempotency-Key": `xpres-${order.reference}`
      },
      body: JSON.stringify({
        phoneNumber: order.phone,
        network: order.network,
        capacity: order.bundle.replace(/GB$/i, ""),
        gateway: "wallet"
      })
    }
  );

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      result.message ||
      result.error ||
      `DataMart purchase failed (${response.status})`
    );
  }

  return result;
}

// CHECK AND SYNCHRONIZE LATEST DATAMART ORDER STATUS
async function syncDataMartOrder(reference) {
  const saved = await pool.query(
    `SELECT reference, datamart_reference, delivery_status
     FROM payments
     WHERE reference = $1`,
    [reference]
  );

  if (!saved.rows.length) return;

  const order = saved.rows[0];

  if (!order.datamart_reference) return;

  if (order.delivery_status === "delivered") return;

  const response = await fetch(
    `${DATAMART_API_URL}/order-status/${encodeURIComponent(order.datamart_reference)}`,
    {
      method: "GET",
      headers: {
        "X-API-Key": DATAMART_API_KEY,
        "Content-Type": "application/json"
      }
    }
  );

  const result = await response.json().catch(() => ({}));

  if (!response.ok || result.status !== "success" || !result.data) {
    throw new Error(
      result.message || "Could not retrieve DataMart order status"
    );
  }

  const providerStatus = String(
    result.data.orderStatus || ""
  ).toLowerCase();

  const statusMap = {
    pending: "pending",
    waiting: "pending",
    processing: "processing",
    completed: "delivered",
    failed: "failed",
    refunded: "failed"
  };

  const deliveryStatus =
    statusMap[providerStatus] || order.delivery_status;

  const notes = {
    pending: "DataMart has received your order. It is waiting to be processed.",
    waiting: "Your order is waiting in DataMart's delivery queue.",
    processing: "DataMart is processing your data order.",
    completed: "Your data bundle has been delivered.",
    failed: "DataMart reports that delivery failed. Please contact XPRES support.",
    refunded: "DataMart reports that this order was refunded. Please contact XPRES support."
  };

    await pool.query(
    `UPDATE payments
     SET delivery_status = $1::varchar,
         delivered_at = CASE
           WHEN $1::varchar = 'delivered'
           THEN COALESCE($2::timestamptz, NOW())
           ELSE NULL
         END,
         delivery_note = $3,
         datamart_response = $4
     WHERE reference = $5`,
    [
      deliveryStatus,
      result.data.updatedAt || null,
      notes[providerStatus] ||
        "Your order status is being checked.",
      JSON.stringify(result),
      reference
    ]
  );

  console.log(
    "XPRES DataMart status synchronized:",
    reference,
    providerStatus
  );
}

// Safely process one paid order through DataMart
async function deliverPaidOrder(reference, transaction) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const orderResult = await client.query(
      `SELECT * FROM payments
       WHERE reference = $1
       FOR UPDATE`,
      [reference]
    );

    if (orderResult.rows.length === 0) {
      throw new Error("XPRES payment record not found");
    }

    const order = orderResult.rows[0];

    if (order.status !== "success") {
      throw new Error("Payment is not confirmed");
    }

    if (
      Math.round(Number(order.amount) * 100) !==
      Number(transaction.amount)
    ) {
      throw new Error("Payment amount mismatch");
    }

    if (order.delivery_status !== "not_started") {
      await client.query("COMMIT");

      return {
        alreadyProcessed: true,
        deliveryStatus: order.delivery_status
      };
    }

    await client.query(
      `UPDATE payments
       SET delivery_status = 'processing'
       WHERE reference = $1`,
      [reference]
    );

    await client.query("COMMIT");

    const networkMap = {
      MTN: "YELLO",
      TELECEL: "TELECEL",
      AIRTELTIGO: "AT_PREMIUM"
    };

    const network =
      networkMap[String(order.network).toUpperCase()];

    if (!network) {
      throw new Error("Unsupported DataMart network");
    }

    const result = await purchaseDataMartOrder({
      reference,
      phone: order.phone,
      network,
      bundle: order.bundle
    });

    if (result.status !== "success") {
      throw new Error(
        result.message || "DataMart purchase unsuccessful"
      );
    }

    const providerStatus =
      String(result.data?.orderStatus || "").toLowerCase();

    const deliveryStatus =
      providerStatus === "completed"
        ? "delivered"
        : "pending";

    await pool.query(
  `UPDATE payments
   SET delivery_status = $1,
       datamart_reference = $2,
       datamart_response = $3,
       delivered_at = CASE
         WHEN $1::text = 'delivered' THEN NOW()
         ELSE NULL
       END,
       delivery_note = $4
   WHERE reference = $5`,
  [
    deliveryStatus,
    result.data?.reference ||
result.data?.orderReference ||
result.data?.purchaseId || null,
    JSON.stringify(result),
    deliveryStatus === "delivered"
      ? "Your data bundle has been delivered."
      : String(
          result.message ||
          result.data?.message ||
          "Your order is still being processed by the network."
        ),
    reference
  ]
);

    console.log(
  "XPRES DataMart FULL RESPONSE:",
  reference,
  JSON.stringify(result)
);

console.log(
  "XPRES DataMart supplier reference:",
  result.data?.orderReference ||
  result.data?.purchaseId ||
  "Not returned"
);

    return {
      alreadyProcessed: false,
      deliveryStatus,
      datamart: result
    };

  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});

    await pool.query(
  `UPDATE payments
   SET delivery_status = 'failed',
       delivery_note = $1,
       datamart_response = $2
   WHERE reference = $3
   AND delivery_status = 'processing'`,
  [
    "Delivery has not completed. XPRES is checking the order.",
    JSON.stringify({ error: error.message }),
    reference
  ]
).catch(console.error);

    console.error("XPRES DataMart delivery error:", error);
    throw error;

  } finally {
    client.release();
  }
}

// Customer checks payment status
app.get("/api/payments/verify/:reference", async (req, res) => {
  try {
    const reference = req.params.reference;

    if (!/^XPR-[0-9]+-[A-F0-9]+$/i.test(reference)) {
      return res.status(400).json({
        success: false,
        message: "Invalid transaction reference"
      });
    }

    const transaction =
      await verifyPaystackTransaction(reference);

    if (
      transaction.status !== "success" ||
      transaction.reference !== reference
    ) {
      return res.json({
        success: true,
        paid: false,
        status: transaction.status
      });
    }
await pool.query(
  `UPDATE payments
   SET status = $1,
       paid_at = $2,
       metadata = $3
   WHERE reference = $4`,
  [
    "success",
    transaction.paid_at,
    JSON.stringify(transaction.metadata || {}),
    reference
  ]
);
        try {
  await deliverPaidOrder(reference, transaction);
} catch (deliveryError) {
  console.error(
    "XPRES delivery is not complete:",
    reference,
    deliveryError.message
  );
}

const savedOrder = await pool.query(
  `SELECT
     phone,
     network,
     bundle,
     status,
     delivery_status,
     delivered_at,
     delivery_note
   FROM payments
   WHERE reference = $1`,
  [reference]
);

const order = savedOrder.rows[0];

return res.json({
  success: true,
  paid: true,
  reference: transaction.reference,
  amount: transaction.amount / 100,
  currency: transaction.currency,
  paid_at: transaction.paid_at,
  recipient: order?.phone || "",
  network: order?.network || "",
  bundle: order?.bundle || "",
  delivery_status: order?.delivery_status || "pending",
  delivered_at: order?.delivered_at || null,
  delivery_note: order?.delivery_note || ""
});

  } catch (error) {
    console.error("Payment verification error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not verify payment"
    });
  }
});


// ============================================
// XPRES CUSTOMER ORDER TRACKING
// ============================================

async function findCustomerOrders(phone) {
    const pendingOrders = await pool.query(
    `SELECT reference
     FROM payments
     WHERE phone = $1
       AND datamart_reference IS NOT NULL
       AND delivery_status <> 'delivered'
     ORDER BY created_at DESC
     LIMIT 100`,
    [phone]
  );

  for (const order of pendingOrders.rows) {
    try {
      await syncDataMartOrder(order.reference);
    } catch (error) {
      console.error(
        "DataMart status refresh failed:",
        order.reference,
        error.message
      );
    }
  }
  const result = await pool.query(
    `SELECT
       reference,
       phone,
       network,
       bundle,
       amount,
       status AS payment_status,
       delivery_status,
       created_at,
paid_at,
delivered_at
     FROM payments
     WHERE phone = $1
     ORDER BY created_at DESC
     LIMIT 100`,
    [phone]
  );

  return result.rows;
}

// TRACK CUSTOMER ORDERS
app.get("/api/orders/track", async (req, res) => {
  try {
    const phone = String(req.query.phone || "").trim();

    if (!validPhone(phone)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid Ghana phone number"
      });
    }

    const orders = await findCustomerOrders(phone);

    return res.json({
      success: true,
      orders
    });

  } catch (error) {
    console.error("XPRES tracking error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not retrieve your orders"
    });
  }
});

// CUSTOMER PURCHASE HISTORY
app.get("/api/orders/history", async (req, res) => {
  try {
    const phone = String(req.query.phone || "").trim();

    if (!validPhone(phone)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid Ghana phone number"
      });
    }

    const orders = await findCustomerOrders(phone);

    return res.json({
      success: true,
      orders
    });

  } catch (error) {
    console.error("XPRES history error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not load purchase history"
    });
  }
});

// Paystack webhook: preserve the original request body
app.post(
  "/api/paystack/webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    try {
      const secret = process.env.PAYSTACK_SECRET_KEY;
      const signature = req.headers["x-paystack-signature"];

      if (!secret || !signature) {
        return res.sendStatus(401);
      }

      const expectedSignature = crypto
        .createHmac("sha512", secret)
        .update(req.rawBody)
        .digest("hex");

      const supplied = Buffer.from(signature, "hex");
      const expected = Buffer.from(expectedSignature, "hex");

      if (
        supplied.length !== expected.length ||
        !crypto.timingSafeEqual(supplied, expected)
      ) {
        return res.sendStatus(401);
      }

      const event = req.body;
      console.log("XPRES webhook received:", event.event);

      if (event.event === "charge.success") {
        const reference = event.data.reference;

        const transaction =
          await verifyPaystackTransaction(reference);

        if (
          transaction.status === "success" &&
          transaction.reference === reference
        ) {
          console.log(
            "Verified XPRES payment:",
            reference,
            transaction.amount
          );

          await pool.query(
  `UPDATE payments
   SET status = $1,
       paid_at = $2,
       metadata = $3
   WHERE reference = $4`,
  [
    "success",
    transaction.paid_at,
    JSON.stringify(transaction.metadata || {}),
    reference
  ]
);
                    await deliverPaidOrder(
            reference,
            transaction
          );

console.log("XPRES payment saved:", reference);
        
        }
      }

      return res.sendStatus(200);

    } catch (error) {
      console.error("Paystack webhook error:", error);
      return res.sendStatus(500);
    }
  }
);


// ======================================================
// XPRES AGENT BACKEND
// ======================================================

const AGENT_PUBLIC_PRICES = {
  MTN: {
    "1GB": 5.30, "2GB": 10.50, "3GB": 15.00,
    "4GB": 19.30, "5GB": 24.50, "6GB": 26.80,
    "8GB": 36.80, "10GB": 44.80, "15GB": 63.50,
    "20GB": 83.80, "25GB": 99.50, "30GB": 121.50,
    "40GB": 163.50, "50GB": 203.50
  },
  AIRTELTIGO: {
    "1GB": 5.30, "2GB": 10.50, "3GB": 15.00,
    "4GB": 19.30, "5GB": 24.50, "6GB": 26.80,
    "8GB": 36.80, "10GB": 44.80, "15GB": 63.50,
    "20GB": 83.80, "25GB": 99.50, "30GB": 121.50,
    "40GB": 163.50, "50GB": 203.50
  },
  TELECEL: {
    "10GB": 40, "15GB": 69, "20GB": 80, "25GB": 110
  }
};

function agentBasePrice(network, bundle) {
  const publicPrice =
    AGENT_PUBLIC_PRICES[String(network).toUpperCase()]?.[
      String(bundle).toUpperCase()
    ];

  if (publicPrice === undefined) return null;

  return Math.round((publicPrice - 4) * 100) / 100;
}

function agentSlug(value) {
  return String(value || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
}

function hashAgentPassword(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, key) => {
      if (error) return reject(error);
      resolve(key.toString("hex"));
    });
  });
}

async function createAgentToken(agent) {
  const secret = process.env.AGENT_TOKEN_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("AGENT_TOKEN_SECRET is not configured");
  }

  const payload = Buffer.from(JSON.stringify({
    id: agent.id,
    phone: agent.phone,
    exp: Date.now() + (7 * 24 * 60 * 60 * 1000)
  })).toString("base64url");

  const signature = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");

  return `${payload}.${signature}`;
}

async function verifyAgentToken(token) {
  const secret = process.env.AGENT_TOKEN_SECRET;

  if (!secret || !token || !token.includes(".")) return null;

  const [payload, suppliedSignature] = token.split(".");
  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");

  const a = Buffer.from(suppliedSignature || "");
  const b = Buffer.from(expectedSignature);

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const data = JSON.parse(
      Buffer.from(payload, "base64url").toString()
    );

    if (!data.exp || data.exp < Date.now()) return null;

    const result = await pool.query(
      `SELECT id, full_name, phone, email, status
       FROM agents WHERE id = $1`,
      [data.id]
    );

    if (!result.rows.length || result.rows[0].status !== "active") {
      return null;
    }

    return result.rows[0];
  } catch {
    return null;
  }
}

async function agentAuth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ")
      ? header.slice(7)
      : "";

    const agent = await verifyAgentToken(token);

    if (!agent) {
      return res.status(401).json({
        success: false,
        message: "Please sign in again"
      });
    }

    req.agent = agent;
    next();
  } catch (error) {
    console.error("Agent authentication error:", error);
    res.status(500).json({
      success: false,
      message: "Authentication error"
    });
  }
}

async function setupAgentDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agents (
      id BIGSERIAL PRIMARY KEY,
      full_name VARCHAR(120) NOT NULL,
      phone VARCHAR(20) UNIQUE NOT NULL,
      email VARCHAR(160) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      status VARCHAR(20) DEFAULT 'active',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS agent_stores (
      agent_id BIGINT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
      business_name VARCHAR(120) NOT NULL,
      agent_name VARCHAR(120) NOT NULL,
      support_phone VARCHAR(20) DEFAULT '',
      description TEXT DEFAULT '',
      whatsapp_link TEXT DEFAULT '',
      announcement TEXT DEFAULT '',
      logo_url TEXT DEFAULT '',
      accent_color VARCHAR(30) DEFAULT '#2563eb',
      slug VARCHAR(80) UNIQUE NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS agent_store_aliases (
      id BIGSERIAL PRIMARY KEY,
      agent_id BIGINT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      slug VARCHAR(80) UNIQUE NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS agent_prices (
      id BIGSERIAL PRIMARY KEY,
      agent_id BIGINT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      network VARCHAR(30) NOT NULL,
      bundle VARCHAR(20) NOT NULL,
      base_price NUMERIC(12,2) NOT NULL,
      selling_price NUMERIC(12,2) NOT NULL,
      UNIQUE(agent_id, network, bundle)
    );

    CREATE TABLE IF NOT EXISTS agent_withdrawals (
      id BIGSERIAL PRIMARY KEY,
      agent_id BIGINT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      amount NUMERIC(12,2) NOT NULL,
      momo_phone VARCHAR(20) NOT NULL,
      momo_name VARCHAR(120) NOT NULL,
      momo_network VARCHAR(30) NOT NULL,
      status VARCHAR(20) DEFAULT 'pending',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      paid_at TIMESTAMPTZ
    );

    ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS base_amount NUMERIC(12,2),
      ADD COLUMN IF NOT EXISTS agent_profit NUMERIC(12,2);
  `);

  console.log("XPRES agent database tables are ready");
}

// AGENT REGISTRATION
app.post("/api/agents/register", async (req, res) => {
  try {
    const { fullName, phone, email, password } = req.body;

    const name = String(fullName || "").trim();
    const mobile = String(phone || "").trim();
    const mail = String(email || "").trim().toLowerCase();

    if (!name || name.length < 2) {
      return res.status(400).json({
        success: false,
        message: "Enter your full name"
      });
    }

    if (!validPhone(mobile)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid Ghana phone number"
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid email address"
      });
    }

    if (typeof password !== "string" || password.length < 8) {
      return res.status(400).json({
        success: false,
        message: "Password must contain at least 8 characters"
      });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = await hashAgentPassword(password, salt);

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const inserted = await client.query(
        `INSERT INTO agents
         (full_name, phone, email, password_hash, password_salt)
         VALUES ($1,$2,$3,$4,$5)
         RETURNING id, full_name, phone, email`,
        [name, mobile, mail, passwordHash, salt]
      );

      const agent = inserted.rows[0];
      const slug = `${agentSlug(name)}-${agent.id}`;

      await client.query(
        `INSERT INTO agent_stores
         (agent_id, business_name, agent_name, support_phone, slug)
         VALUES ($1,$2,$3,$4,$5)`,
        [agent.id, name, name, mobile, slug]
      );

      for (const [network, bundles] of Object.entries(AGENT_PUBLIC_PRICES)) {
        for (const [bundle] of Object.entries(bundles)) {
          const base = agentBasePrice(network, bundle);

          await client.query(
            `INSERT INTO agent_prices
             (agent_id, network, bundle, base_price, selling_price)
             VALUES ($1,$2,$3,$4,$4)`,
            [agent.id, network, bundle, base]
          );
        }
      }

      await client.query("COMMIT");

      return res.status(201).json({
        success: true,
        message: "Account created. You can now sign in.",
        agent: {
          id: agent.id,
          fullName: agent.full_name,
          phone: agent.phone,
          email: agent.email
        }
      });
    } catch (error) {
      await client.query("ROLLBACK");

      if (error.code === "23505") {
        return res.status(409).json({
          success: false,
          message: "This phone number or email is already registered"
        });
      }

      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Agent registration error:", error);
    res.status(500).json({
      success: false,
      message: "Could not create your account"
    });
  }
});

// AGENT LOGIN
app.post("/api/agents/login", async (req, res) => {
  try {
    const login = String(req.body.login || "").trim().toLowerCase();
    const password = req.body.password;

    if (!login || typeof password !== "string") {
      return res.status(400).json({
        success: false,
        message: "Enter your phone/email and password"
      });
    }

    const result = await pool.query(
      `SELECT * FROM agents
       WHERE LOWER(email) = $1 OR phone = $2
       LIMIT 1`,
      [login, login]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        success: false,
        message: "Incorrect login details"
      });
    }

    const agent = result.rows[0];

    if (agent.status !== "active") {
      return res.status(403).json({
        success: false,
        message: "Your account is not active"
      });
    }

    const submittedHash = await hashAgentPassword(
      password,
      agent.password_salt
    );

    const a = Buffer.from(submittedHash, "hex");
    const b = Buffer.from(agent.password_hash, "hex");

    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({
        success: false,
        message: "Incorrect login details"
      });
    }

    const token = await createAgentToken(agent);

    res.json({
      success: true,
      token,
      agent: {
        id: agent.id,
        fullName: agent.full_name,
        phone: agent.phone,
        email: agent.email
      }
    });
  } catch (error) {
    console.error("Agent login error:", error);
    res.status(500).json({
      success: false,
      message: "Could not sign in"
    });
  }
});

// GET AGENT PROFILE AND STORE
app.get("/api/agents/me", agentAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.id, a.full_name, a.phone, a.email,
              s.business_name, s.agent_name, s.support_phone,
              s.description, s.whatsapp_link, s.announcement,
              s.logo_url, s.accent_color, s.slug
       FROM agents a
       JOIN agent_stores s ON s.agent_id = a.id
       WHERE a.id = $1`,
      [req.agent.id]
    );

    res.json({ success: true, agent: result.rows[0] });
  } catch (error) {
    console.error("Agent profile error:", error);
    res.status(500).json({
      success: false,
      message: "Could not load account"
    });
  }
});

// UPDATE STORE SETTINGS
app.put("/api/agents/store", agentAuth, async (req, res) => {
  try {
    const {
      businessName, agentName, supportPhone, description,
      whatsappLink, announcement, logoUrl, accentColor
    } = req.body;

    if (!String(businessName || "").trim()) {
      return res.status(400).json({
        success: false,
        message: "Business name is required"
      });
    }

    if (supportPhone && !validPhone(String(supportPhone))) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid support phone number"
      });
    }

    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      const current = await client.query(
        "SELECT slug FROM agent_stores WHERE agent_id = $1 FOR UPDATE",
        [req.agent.id]
      );

      const oldSlug = current.rows[0].slug;
      const newSlug = `${agentSlug(businessName)}-${req.agent.id}`;

      await client.query(
        `UPDATE agent_stores
         SET business_name=$1, agent_name=$2, support_phone=$3,
             description=$4, whatsapp_link=$5, announcement=$6,
             logo_url=$7, accent_color=$8, slug=$9,
             updated_at=NOW()
         WHERE agent_id=$10`,
        [
          String(businessName).trim(),
          String(agentName || businessName).trim(),
          String(supportPhone || ""),
          String(description || ""),
          String(whatsappLink || ""),
          String(announcement || ""),
          String(logoUrl || ""),
          String(accentColor || "#2563eb"),
          newSlug,
          req.agent.id
        ]
      );

      if (oldSlug !== newSlug) {
        await client.query(
          `INSERT INTO agent_store_aliases (agent_id, slug)
           VALUES ($1,$2) ON CONFLICT (slug) DO NOTHING`,
          [req.agent.id, oldSlug]
        );
      }

      await client.query("COMMIT");

      res.json({
        success: true,
        message: "Store settings saved",
        slug: newSlug
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error("Store update error:", error);
    res.status(500).json({
      success: false,
      message: "Could not save store settings"
    });
  }
});

// GET AGENT PRICES
app.get("/api/agents/prices", agentAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT network, bundle, base_price, selling_price
       FROM agent_prices
       WHERE agent_id = $1
       ORDER BY network, bundle`,
      [req.agent.id]
    );

    res.json({ success: true, prices: result.rows });
  } catch (error) {
    console.error("Agent prices error:", error);
    res.status(500).json({
      success: false,
      message: "Could not load prices"
    });
  }
});

// UPDATE ONE AGENT PRICE
app.put("/api/agents/prices", agentAuth, async (req, res) => {
  try {
    const network = String(req.body.network || "").toUpperCase();
    const bundle = String(req.body.bundle || "").toUpperCase();
    const sellingPrice = Number(req.body.sellingPrice);
    const basePrice = agentBasePrice(network, bundle);

    if (
      basePrice === null ||
      !Number.isFinite(sellingPrice) ||
      sellingPrice < basePrice
    ) {
      return res.status(400).json({
        success: false,
        message: "Selling price cannot be below the agent base price"
      });
    }

    await pool.query(
      `UPDATE agent_prices
       SET selling_price = $1
       WHERE agent_id = $2 AND network = $3 AND bundle = $4`,
      [sellingPrice, req.agent.id, network, bundle]
    );

    res.json({
      success: true,
      message: "Price updated",
      basePrice,
      sellingPrice
    });
  } catch (error) {
    console.error("Agent price update error:", error);
    res.status(500).json({
      success: false,
      message: "Could not update price"
    });
  }
});

// AGENT ORDERS
app.get("/api/agents/orders", agentAuth, async (req, res) => {
  try {
    const search = String(req.query.search || "").trim();

    const result = await pool.query(
      `SELECT reference, phone, network, bundle, amount,
              status, delivery_status, created_at, paid_at
       FROM payments
       WHERE agent_id = $1
       AND (
         $2 = '' OR reference ILIKE '%' || $2 || '%'
         OR phone ILIKE '%' || $2 || '%'
         OR bundle ILIKE '%' || $2 || '%'
       )
       ORDER BY created_at DESC
       LIMIT 200`,
      [String(req.agent.id), search]
    );

    res.json({ success: true, orders: result.rows });
  } catch (error) {
    console.error("Agent orders error:", error);
    res.status(500).json({
      success: false,
      message: "Could not load orders"
    });
  }
});

// AGENT DASHBOARD SUMMARY
app.get("/api/agents/dashboard", agentAuth, async (req, res) => {
  try {
    const stats = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'success') AS total_orders,
         COALESCE(SUM(amount) FILTER (WHERE status = 'success'), 0) AS total_sales,
         COALESCE(SUM(agent_profit) FILTER (WHERE status = 'success'), 0) AS total_profit
       FROM payments
       WHERE agent_id = $1`,
      [String(req.agent.id)]
    );

    const recent = await pool.query(
      `SELECT reference, phone, network, bundle, amount,
              status, delivery_status, created_at
       FROM payments
       WHERE agent_id = $1
       ORDER BY created_at DESC
       LIMIT 5`,
      [String(req.agent.id)]
    );

    const todayProfit = await pool.query(
      `SELECT COALESCE(SUM(agent_profit),0) AS amount
       FROM payments
       WHERE agent_id = $1
       AND status = 'success'
       AND paid_at >= date_trunc('day', NOW() AT TIME ZONE 'Africa/Accra')
                        AT TIME ZONE 'Africa/Accra'`,
      [String(req.agent.id)]
    );

    const available = await pool.query(
      `SELECT COALESCE(SUM(p.agent_profit),0) AS amount
       FROM payments p
       WHERE p.agent_id = $1
       AND p.status = 'success'
       AND p.paid_at <
         date_trunc('day', NOW() AT TIME ZONE 'Africa/Accra')
         AT TIME ZONE 'Africa/Accra'
       AND NOT EXISTS (
         SELECT 1 FROM agent_withdrawals w
         WHERE w.agent_id = p.agent_id
         AND w.status IN ('pending','paid')
         AND w.created_at >= p.paid_at
       )`,
      [String(req.agent.id)]
    );

    res.json({
      success: true,
      stats: stats.rows[0],
      todayProfit: todayProfit.rows[0].amount,
      availableWithdrawal: available.rows[0].amount,
      recentOrders: recent.rows
    });
  } catch (error) {
    console.error("Agent dashboard error:", error);
    res.status(500).json({
      success: false,
      message: "Could not load dashboard"
    });
  }
});

// REQUEST WITHDRAWAL
app.post("/api/agents/withdrawals", agentAuth, async (req, res) => {
  try {
    const amount = Number(req.body.amount);
    const momoPhone = String(req.body.momoPhone || "").trim();
    const momoName = String(req.body.momoName || "").trim();
    const momoNetwork = String(req.body.momoNetwork || "").trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: "Enter a valid withdrawal amount"
      });
    }

    if (!validPhone(momoPhone) || !momoName || !momoNetwork) {
      return res.status(400).json({
        success: false,
        message: "Enter valid mobile money details"
      });
    }

    const result = await pool.query(
      `SELECT COALESCE(SUM(agent_profit),0) AS amount
       FROM payments
       WHERE agent_id = $1
       AND status = 'success'
       AND paid_at <
         date_trunc('day', NOW() AT TIME ZONE 'Africa/Accra')
         AT TIME ZONE 'Africa/Accra'`,
      [String(req.agent.id)]
    );

    const pending = await pool.query(
      `SELECT COALESCE(SUM(amount),0) AS amount
       FROM agent_withdrawals
       WHERE agent_id = $1 AND status IN ('pending','paid')`,
      [req.agent.id]
    );

    const available =
      Number(result.rows[0].amount) -
      Number(pending.rows[0].amount);

    if (amount > available) {
      return res.status(400).json({
        success: false,
        message: "Withdrawal amount exceeds your available balance",
        available: Math.max(0, available)
      });
    }

    const inserted = await pool.query(
      `INSERT INTO agent_withdrawals
       (agent_id, amount, momo_phone, momo_name, momo_network)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING *`,
      [req.agent.id, amount, momoPhone, momoName, momoNetwork]
    );

    res.status(201).json({
      success: true,
      message: "Withdrawal request submitted",
      withdrawal: inserted.rows[0]
    });
  } catch (error) {
    console.error("Agent withdrawal error:", error);
    res.status(500).json({
      success: false,
      message: "Could not submit withdrawal request"
    });
  }
});

// LIST AGENT WITHDRAWALS
app.get("/api/agents/withdrawals", agentAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, amount, momo_phone, momo_name, momo_network,
              status, created_at, paid_at
       FROM agent_withdrawals
       WHERE agent_id = $1
       ORDER BY created_at DESC`,
      [req.agent.id]
    );

    res.json({ success: true, withdrawals: result.rows });
  } catch (error) {
    console.error("Withdrawal history error:", error);
    res.status(500).json({
      success: false,
      message: "Could not load withdrawal history"
    });
  }
});

// PUBLIC STORE LOOKUP BY CURRENT OR OLD SLUG
app.get("/api/stores/:slug", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT s.business_name, s.agent_name, s.support_phone,
              s.description, s.whatsapp_link, s.announcement,
              s.logo_url, s.accent_color, s.slug, s.agent_id
       FROM agent_stores s
       WHERE s.slug = $1
       OR s.agent_id = (
         SELECT agent_id FROM agent_store_aliases WHERE slug = $1
       )
       LIMIT 1`,
      [req.params.slug]
    );

    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Store not found"
      });
    }

    const store = result.rows[0];

    const prices = await pool.query(
      `SELECT network, bundle, selling_price
       FROM agent_prices
       WHERE agent_id = $1
       ORDER BY network, bundle`,
      [store.agent_id]
    );

    delete store.agent_id;

    res.json({
      success: true,
      store,
      prices: prices.rows
    });
  } catch (error) {
    console.error("Public store lookup error:", error);
    res.status(500).json({
      success: false,
      message: "Could not load store"
    });
  }
});


// Start server after database and agent setup
setupDatabase()
  .then(async () => {
    await setupAgentDatabase();

    app.listen(PORT, "0.0.0.0", () => {
      console.log(`XPRES API running on port ${PORT}`);
    });
  })
  .catch((error) => {
    console.error("Database setup failed:", error);
    process.exit(1);
  });

