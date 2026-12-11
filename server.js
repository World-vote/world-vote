
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const { randomUUID } = require("crypto");

const app = express();
app.use(express.json());

const {
  PORT = 3000,
  APP_URL,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  PAYPAL_CLIENT_ID,
  PAYPAL_CLIENT_SECRET,
  PAYPAL_MODE = "sandbox"
} = process.env;

const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const paypalBase = PAYPAL_MODE === "live"
  ? "https://api-m.paypal.com"
  : "https://api-m.sandbox.paypal.com";

async function paypalToken() {
  const credentials = Buffer.from(
    `${PAYPAL_CLIENT_ID}:${PAYPAL_CLIENT_SECRET}`
  ).toString("base64");

  const response = await fetch(`${paypalBase}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: "grant_type=client_credentials"
  });

  const data = await response.json();
  if (!response.ok) throw new Error("PayPal authentication failed");
  return data.access_token;
}

app.use(express.static("public"));

app.post("/api/create-order", async (req, res) => {
  try {
    const { choice } = req.body;

    if (!["male", "female"].includes(choice)) {
      return res.status(400).json({ error: "Invalid choice" });
    }

    const voteId = randomUUID();

    const { error: insertError } = await db
      .from("votes")
      .insert({
        id: voteId,
        choice,
        status: "pending"
      });

    if (insertError) throw insertError;

    const token = await paypalToken();

    const response = await fetch(`${paypalBase}/v2/checkout/orders`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: voteId,
          custom_id: voteId,
          amount: {
            currency_code: "USD",
            value: "1.00"
          }
        }],
        payment_source: {
          paypal: {
            experience_context: {
              user_action: "PAY_NOW",
              return_url: `${APP_URL}/?payment=return&vote=${voteId}`,
              cancel_url: `${APP_URL}/?payment=cancel`
            }
          }
        }
      })
    });

    const order = await response.json();
    if (!response.ok) throw new Error("PayPal could not create the order");

    const approve = order.links?.find(link => link.rel === "payer-action")
      || order.links?.find(link => link.rel === "approve");

    if (!approve) throw new Error("PayPal approval link missing");

    const { error: updateError } = await db
      .from("votes")
      .update({ order_id: order.id })
      .eq("id", voteId);

    if (updateError) throw updateError;

    res.json({
      orderId: voteId,
      approveUrl: approve.href
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Could not start payment" });
  }
});

app.post("/api/capture-order", async (req, res) => {
  try {
    const { voteId, orderId } = req.body;

    if (!voteId || !orderId) {
      return res.status(400).json({ error: "Missing payment information" });
    }

    const { data: vote, error } = await db
      .from("votes")
      .select("*")
      .eq("id", voteId)
      .single();

    if (error || !vote || vote.order_id !== orderId) {
      return res.status(400).json({ error: "Invalid vote or order" });
    }

    if (vote.status === "completed") {
      return res.json({ message: "Your vote has already been counted." });
    }

    const token = await paypalToken();

    const response = await fetch(
      `${paypalBase}/v2/checkout/orders/${orderId}/capture`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        }
      }
    );

    const payment = await response.json();

    if (!response.ok || payment.status !== "COMPLETED") {
      return res.status(400).json({ error: "Payment not completed" });
    }

    const capture = payment.purchase_units?.[0]?.payments?.captures?.[0];
    const payerId = payment.payer?.payer_id;

    if (
      payment.purchase_units?.[0]?.custom_id !== voteId ||
      capture?.amount?.value !== "1.00" ||
      capture?.amount?.currency_code !== "USD" ||
      !payerId
    ) {
      return res.status(400).json({ error: "Payment verification failed" });
    }

    const { error: updateError } = await db
      .from("votes")
      .update({
        status: "completed",
        paypal_payer_id: payerId
      })
      .eq("id", voteId)
      .eq("status", "pending");

    if (updateError) {
      return res.status(409).json({
        error: "This PayPal account may already have voted."
      });
    }

    res.json({ message: "Payment verified. Your vote is counted!" });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Could not verify payment" });
  }
});

app.get("/api/results", async (req, res) => {
  try {
    const { data, error } = await db
      .from("votes")
      .select("choice")
      .eq("status", "completed");

    if (error) throw error;

    const male = data.filter(v => v.choice === "male").length;
    const female = data.filter(v => v.choice === "female").length;

    res.json({ male, female, total: male + female });
  } catch (error) {
    res.status(500).json({ error: "Could not load results" });
  }
});

app.listen(PORT, () => {
  console.log(`WORLD VOTE server running on port ${PORT}`);
});
        
