import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = join(root, 'build');
const releaseRoot = join(root, 'release');
const appDir = join(releaseRoot, 'DiaryPickup-portable');
const exeName = '拾訊.exe';
const EMBEDDED_ENV_KEY_SEED = 'pickup-portable-embedded-env-v1';
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

function encryptEnv(env) {
  const key = createHash('sha256').update(EMBEDDED_ENV_KEY_SEED).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(env), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

function loadEnv() {
  const envPath = join(root, '.env');
  const env = existsSync(envPath) ? dotenv.parse(readFileSync(envPath, 'utf8')) : {};
  // Local exe is a backup: do not poll Telegram by default. Override in app/.env if needed.
  if (!env.PICKUP_LOCAL_BACKUP) env.PICKUP_LOCAL_BACKUP = '1';
  return env;
}

function copyRuntimeModules() {
  const sourceRoot = join(root, 'node_modules');
  const targetRoot = join(appDir, 'runtime', 'node_modules');
  const seen = new Set();
  function copyPackage(name) {
    if (seen.has(name)) return;
    seen.add(name);
    const from = join(sourceRoot, name);
    if (!existsSync(from)) return;
    const to = join(targetRoot, name);
    cpSync(from, to, { recursive: true });
    const pkg = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      if (existsSync(join(sourceRoot, dep))) copyPackage(dep);
    }
  }
  for (const name of [
    'sharp',
    'tesseract.js',
    '@tesseract.js-data/chi_tra',
    '@tesseract.js-data/eng',
  ])
    copyPackage(name);
  writeFileSync(join(appDir, 'runtime', 'package.json'), '{"private":true}\n');
}

const usage = `拾訊 可攜備援版 使用說明
========================

1. 請先把整個資料夾解壓縮到本機可寫入的位置（例如桌面），不要在壓縮檔內或雲端同步資料夾直接執行。
2. 雙擊「${exeName}」啟動，稍候瀏覽器會自動開啟 http://127.0.0.1:3000。
3. 第一次使用請在網頁註冊帳號，輸入例如「明天 18:00 交報告」測試。
4. 資料會儲存在本資料夾的 data 子資料夾（pickup.sqlite、accounts.key）。
   備份或搬移時請先關閉程式，再複製整個 data 資料夾；請勿把 data 上傳到公開位置。

設定與修改
----------
- 執行檔內已包含加密的預設設定，不需要原始碼。
- 本機備援版預設不啟動 Telegram 輪詢，避免和其他部署（例如 noconfig）搶同一個 Bot Token。
- 日後要修改設定，可在「${exeName}」旁新增一個 .env 文字檔（可用記事本編輯），
  重啟程式後會覆寫內嵌設定。例如：
    PICKUP_LOCAL_BACKUP=0
    OPENAI_API_KEY=
    OPENAI_MODEL=gpt-4o-mini
- 若要在備援版啟用 Telegram，必須先確認其他部署已停止使用同一個 Bot Token；
  在 .env 設定 PICKUP_LOCAL_BACKUP=0 並填入 TELEGRAM_BOT_TOKEN。
- 刪除 .env 後就會恢復使用執行檔內建的加密設定。

注意
----
- 程式關閉後就不會有提醒；本機版只監聽 127.0.0.1:3000，僅供本機使用。
- 關閉黑色視窗即停止服務。
- 圖片 OCR 首次執行可能較慢，需要資料夾內的 runtime 子資料夾完整存在。
`;

async function main() {
  rmSync(buildDir, { recursive: true, force: true });
  mkdirSync(buildDir, { recursive: true });
  mkdirSync(appDir, { recursive: true });

  const env = loadEnv();
  const embedded = encryptEnv(env);
  const outfile = join(buildDir, 'sea-main.cjs');
  await build({
    entryPoints: [join(root, 'src', 'main.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    keepNames: true,
    logLevel: 'warning',
    define: {
      __PICKUP_ENV_BLOB__: JSON.stringify(embedded),
    },
  });

  const seaConfig = {
    main: outfile,
    output: join(buildDir, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
  };
  const seaConfigPath = join(buildDir, 'sea-config.json');
  writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));

  let result = spawnSync(process.execPath, ['--experimental-sea-config', seaConfigPath], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error('SEA blob 產生失敗');

  const exePath = join(appDir, exeName);
  cpSync(process.execPath, exePath);
  result = spawnSync(
    process.execPath,
    [
      join(root, 'node_modules', 'postject', 'dist', 'cli.js'),
      exePath,
      'NODE_SEA_BLOB',
      join(buildDir, 'sea-prep.blob'),
      '--sentinel-fuse',
      SEA_FUSE,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  if (result.status !== 0) throw new Error('SEA 注入失敗');

  cpSync(join(root, 'web'), join(appDir, 'web'), { recursive: true });
  copyRuntimeModules();
  writeFileSync(join(appDir, '使用說明.txt'), usage, 'utf8');
  writeFileSync(
    join(appDir, '.env.example'),
    `# 可選：在執行檔旁建立 .env 可覆寫內嵌設定\n# PICKUP_LOCAL_BACKUP=0\n# OPENAI_API_KEY=\n# OPENAI_MODEL=gpt-4o-mini\n# TELEGRAM_BOT_TOKEN=\n`,
    'utf8',
  );

  console.log('可攜版已建立：' + appDir);

  // Zip with a stable folder name using Windows built-in tar/Compress-Archive.
  const zipPath = join(releaseRoot, 'DiaryPickup-portable.zip');
  rmSync(zipPath, { force: true });
  result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path "${appDir}" -DestinationPath "${zipPath}" -Force`,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  if (result.status === 0) console.log('壓縮檔已建立：' + zipPath);
  else console.warn('壓縮檔建立失敗，請手動壓縮 release 資料夾。');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
