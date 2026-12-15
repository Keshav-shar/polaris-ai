// The Vercel Node function (Phase 14): the whole Express API as one function, every path rewritten here by
// vercel.json. Vercel injects the env (no dotenv); composition/serverless-app.ts refuses an in-memory build path.
import { createServerlessApp } from "../src/composition/serverless-app";
import pkg from "../package.json";

export default createServerlessApp(process.env, pkg.version);
