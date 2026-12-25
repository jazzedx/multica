#!/usr/bin/env node
// Logs in on the real site once, re-hosts the session cookies for localhost
// (the tunnelled dev server talks to the same backend, so the JWT is valid
// there), and opens the local dev server already signed in.
//
//   node .agents/skills/multica-local-debug/scripts/open-local.cjs [--page /vertex-ai/issues] [--state] [--headless]
//
// Credentials come from MULTICA_LOGIN_EMAIL / MULTICA_LOGIN_PASSWORD (see the
// vertex-dev-infra skill in the user's skill directory); nothing is stored in
// the repo. The exported storageState goes to %TEMP%/multica-local-debug/auth.json.
const fs = require("fs");
const os = require("os");
const path = require("path");

const repoRoot = path.resolve(__dirname, "../../../..");
const { chromium } = require(path.join(repoRoot, "node_modules/playwright"));

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

// The site origin is intentionally not defaulted: it is environment-specific
// and must not live in the repo. Set MULTICA_SITE_ORIGIN (see vertex-dev-infra).
const SITE = value("--site", process.env.MULTICA_SITE_ORIGIN);
const LOCAL = value("--local", process.env.MULTICA_LOCAL_ORIGIN || "http://localhost:3000");
const PAGE = value("--page", "/vertex-ai/feedback");
const EXPORT_STATE = flag("--state");
const HEADLESS = flag("--headless");
const EMAIL = process.env.MULTICA_LOGIN_EMAIL;
const PASSWORD = process.env.MULTICA_LOGIN_PASSWORD;

if (!EMAIL || !PASSWORD || !SITE) {
  console.error("Set MULTICA_SITE_ORIGIN, MULTICA_LOGIN_EMAIL and MULTICA_LOGIN_PASSWORD first (see vertex-dev-infra).");
  process.exit(1);
}

(async () => {
  const browser = await chromium.launch({ headless: HEADLESS });
  const site = await browser.newContext({ locale: "zh-CN" });

  // 1) Mint the session on the configured origin — the backend pins sign-in to it.
  const login = await site.newPage();
  await login.goto(`${SITE}/login`, { waitUntil: "domcontentloaded", timeout: 90_000 });
  const passwordToggle = login.getByRole("button", { name: "使用密码登录" });
  // The toggle only exists after hydration; give it a moment before deciding.
  await passwordToggle.waitFor({ timeout: 20_000 }).catch(() => {});
  if (await passwordToggle.count()) await passwordToggle.click();
  await login.locator('input[name="identifier"], input[type="password"]').first().waitFor({ timeout: 15_000 }).catch(() => {});
  await login.fill('input[name="identifier"], input[type="email"]', EMAIL);
  if (await login.locator('input[type="password"]').count()) {
    await login.fill('input[type="password"]', PASSWORD);
    await login.getByRole("button", { name: /^登录$|^Sign in$|^Continue$/ }).first().click();
  } else {
    await login.getByRole("button", { name: /发送验证码|Continue|继续/ }).first().click();
    console.error("This site only offers email-code sign-in; no session was minted.");
    process.exit(2);
  }
  await login.waitForURL((u) => !u.toString().includes("/login"), { timeout: 60_000 });
  const cookies = await site.cookies();

  // 2) Re-host the session for the local origin.
  const local = cookies
    .filter((c) => c.name.startsWith("multica_"))
    .map((c) => ({ ...c, domain: new URL(LOCAL).hostname, path: "/", secure: false, sameSite: "Lax" }));
  const ctx = await browser.newContext({ locale: "zh-CN", viewport: HEADLESS ? { width: 1440, height: 900 } : null });
  await ctx.addCookies(local);

  const me = await ctx.request.get(`${LOCAL}/api/me`);
  if (me.status() !== 200) {
    console.error(`Local backend rejected the session (${me.status()}). Is the dev server pointing at the tunnelled backend? Check ${LOCAL}/health.`);
    process.exit(3);
  }

  if (EXPORT_STATE) {
    const dir = path.join(os.tmpdir(), "multica-local-debug");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "auth.json");
    await ctx.storageState({ path: file });
    console.log("storageState written to", file);
  }

  // 3) Open the page (headed) and keep the job alive until the window closes.
  const page = await ctx.newPage();
  await page.goto(`${LOCAL}${PAGE}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  console.log(`opened ${LOCAL}${PAGE} as ${EMAIL}`);
  if (HEADLESS) {
    await page.screenshot({ path: path.join(os.tmpdir(), "multica-local-debug", "open-local.png"), fullPage: true });
    await browser.close();
    return;
  }
  await new Promise((resolve) => browser.on("disconnected", resolve));
})().catch((e) => {
  console.error("FATAL", e.message);
  process.exit(1);
});
