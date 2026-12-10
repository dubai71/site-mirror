const fs = require("fs");
const { chromium } = require("@playwright/test");

async function main() {
  const [url, outPath, waitArg = "15000", minBytesArg = "0", attemptsArg = "1"] = process.argv.slice(2);
  const waitMs = Number(waitArg);
  const minBytes = Number(minBytesArg);
  const attempts = Number(attemptsArg);

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(Math.max(waitMs + 5000, 10000));

  let lastSize = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(waitMs);
    await page.screenshot({ path: outPath });
    lastSize = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0;
    if (lastSize >= minBytes) break;
  }

  await browser.close();
  if (lastSize < minBytes) {
    throw new Error(`Screenshot abaixo do minimo: ${lastSize} < ${minBytes}`);
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
