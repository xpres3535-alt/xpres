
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
const DATAMART_API_URL = "https://api.datamartgh.shop/api";

const DATAMART_API_KEY = process.env.DATAMART_API_KEY;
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
  ADD COLUMN IF NOT EXISTS datamart_response JSONB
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
// Verify customer phone number with DataMart
app.post("/api/datamart/verify-number", async (req, res) => {
  try {
    if (!DATAMART_API_KEY) {
      return res.status(500).json({
        success: false,
        message: "DataMart API key is missing"
      });
    }

    const { phoneNumber, network } = req.body;

    if (!validPhone(String(phoneNumber || ""))) {
      return res.status(400).json({
        success: false,
        message: "Invalid Ghana phone number"
      });
    }

    const response = await fetch(
      `${DATAMART_API_URL}/developer/verify-number`,
      {
        method: "POST",
        headers: {
          "X-API-Key": DATAMART_API_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          phoneNumber,
          network
        })
      }
    );

    const result = await response.json();

    return res.status(response.status).json(result);

  } catch (error) {
    console.error("DataMart phone verification error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not verify phone number"
    });
  }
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
      callback_url: process.env.XPRES_CALLBACK_URL || undefined,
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

    if (!response.ok || !result.status) {
      return res.status(400).json({
        success: false,
        message: result.message || "Could not initialize payment"
      });
    }

    return res.json({
      success: true,
      reference,
      authorization_url: result.data.authorization_url,
      access_code: result.data.access_code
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
        "X-Idempotency-Key": order.reference
      },
      body: JSON.stringify({
        phoneNumber: order.phone,
        network: order.network,
        capacity: Number(order.bundle.replace(/GB/i, "")),
        gateway: "wallet",
        ref: order.reference
      })
    }
  );

  const result = await response.json();

  if (!response.ok) {
    throw new Error(
      result.message || "DataMart purchase failed"
    );
  }

  return result;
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
           datamart_response = $3
       WHERE reference = $4`,
      [
        deliveryStatus,
        result.data?.orderReference ||
          result.data?.purchaseId || null,
        JSON.stringify(result),
        reference
      ]
    );

    console.log(
      "XPRES DataMart delivery:",
      reference,
      deliveryStatus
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
           datamart_response = $1
       WHERE reference = $2
       AND delivery_status = 'processing'`,
      [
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
        const delivery = await deliverPaidOrder(
      reference,
      transaction
    );
    return res.json({
      success: true,
      paid: true,
      reference: transaction.reference,
      amount: transaction.amount / 100,
      currency: transaction.currency,
      paid_at: transaction.paid_at,
      metadata: transaction.metadata,
            delivery_status: delivery.deliveryStatus,
    });

  } catch (error) {
    console.error("Payment verification error:", error);

    return res.status(500).json({
      success: false,
      message: "Could not verify payment"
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

// Start server after database setup
setupDatabase()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log(`XPRES API running on port ${PORT}`);
    });
  })
  .catch((error) => {
    console.error("Database setup failed:", error);
    process.exit(1);
  });
