const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json());

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "XPRES API is running"
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    service: "XPRES",
    status: "online"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`XPRES API running on port ${PORT}`);
});
