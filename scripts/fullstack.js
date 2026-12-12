const path = require("node:path");
const { execFileSync } = require("node:child_process");
const frontend = path.resolve(__dirname, "../../Sijillix_fr");
const dist = path.resolve(process.env.FRONTEND_DIST || path.join(frontend, "dist"));
execFileSync(process.execPath, [path.join(frontend, "node_modules/vite/bin/vite.js"), "build", "--outDir", dist], {
  cwd: frontend, stdio: "inherit", env: { ...process.env, VITE_API_URL: "/api" },
});
process.env.FRONTEND_DIST = dist;
process.env.HOST ||= "127.0.0.1";
require("../server").startServer();
