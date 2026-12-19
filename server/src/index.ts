import "dotenv/config";
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 4100);
const app = createApp();

app.listen(port, () => {
  console.log(`Elevante Month-End Close server running on http://localhost:${port}`);
});
