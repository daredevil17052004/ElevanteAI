import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config();

const port = Number(process.env.PORT ?? 4100);
const app = createApp();

app.listen(port, () => {
  console.log(`Elevante Month-End Close server running on http://localhost:${port}`);
});
