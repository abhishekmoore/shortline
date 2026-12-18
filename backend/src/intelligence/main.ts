import { createIntelligenceApp } from "./server.js";

const port = Number(process.env.INTELLIGENCE_PORT || 8083);
const app = createIntelligenceApp();
app.listen(port, "127.0.0.1", () => {
  console.log(`shortline-intelligence listening on 127.0.0.1:${port}`);
});
