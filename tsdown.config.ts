import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsdown'

/**
 * 版本号在构建时注入客户端 bundle。
 *
 * 客户端代码里没有可靠的版本来源（package.json 不进 files 白名单、也无法在浏览器里
 * 读），而「复制诊断」和标题栏都需要它。构建期替换成字面量是最便宜的方案：
 * 不新增运行时依赖，也不靠宿主多一个接口（那会让用户为了看版本号重启一次 DSH）。
 */
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: 'esm',
    platform: 'node',
    dts: true,
    clean: false,
    outExtensions: () => ({ js: '.js' }),
  },
  {
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: 'esm',
    platform: 'browser',
    dts: true,
    clean: false,
    outExtensions: () => ({ js: '.js' }),
    // DSH requires ONE client.js file: no code splitting, everything inlined.
    // build.mjs then wraps it into window.__ModuleLoader__.load(...).
    // A dynamic import() would break: its relative path resolves against the
    // PAGE url, not this bundle, so the chunk 404s and clicks do nothing.
    noCodeSplit: true,
    // Shell-provided modules stay as loader `require()` calls.
    external: ['react', 'react-dom/client', '@deepseek-ai/dsh-client-runtime/client'],
    // 客户端里 __AGNES_VERSION__ 由这里替换为字符串字面量
    define: { __AGNES_VERSION__: JSON.stringify(pkg.version) },
  },
])
