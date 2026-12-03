// 把 core 的 worker（host + 内置塞壬）打成一个 CommonJS 文件；第三方平台由独立插件包提供。
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
process.chdir(root);
const source = path.resolve(process.argv[2] || 'output/resources/MusicBridge');
const output = path.resolve(process.argv[3] || 'output/bridge-build');
const bridgeOutput = path.join(output, 'MusicBridge');
const iosRuntime = process.env.RHINE_IOS_BUILD === '1';
const androidRuntime = process.env.RHINE_ANDROID_BUILD === '1';
const mobileRuntime = iosRuntime || androidRuntime;
const webApisFile = androidRuntime ? 'android-web-apis.cjs' : 'ios-web-apis.cjs';
const desktopFurigana = !mobileRuntime && ['darwin', 'win32'].includes(process.platform);

/** 校验 esbuild 没有留下无法打包的动态 require，避免发布后才暴露缺模块。 */
function failOnDynamicRequires(result) {
    const dynamic = result.warnings.filter((warning) => /will not be bundled/.test(warning.text));
    if (!dynamic.length) {
        return;
    }
    const details = dynamic.map((warning) => `${warning.location?.file || '?'}: ${warning.text}`);
    throw new Error('Unbundled dynamic require found:\n' + details.join('\n'));
}

function copyFuriganaResources() {
    const modules = path.join(source, 'node_modules');
    fs.cpSync(path.join(modules, 'kuromoji/dict'), path.join(bridgeOutput, 'kuromoji-dict'), {
        recursive: true,
    });
    const licenses = path.join(bridgeOutput, 'kuromoji-licenses');
    fs.mkdirSync(licenses, { recursive: true });
    for (const [name, file] of [
        ['kuromoji', 'LICENSE-2.0.txt'],
        ['kuromoji', 'NOTICE.md'],
        ['wanakana', 'LICENSE'],
        ['async', 'LICENSE'],
        ['lodash', 'LICENSE'],
        ['doublearray', 'LICENSE.txt'],
        ['zlibjs', 'LICENSE'],
    ]) {
        fs.copyFileSync(path.join(modules, name, file), path.join(licenses, name + '-' + file));
    }
}

async function main() {
    if (!fs.existsSync(path.join(source, 'node_modules'))) {
        throw new Error('Bridge dependencies are missing; run npm run build first');
    }
    fs.rmSync(bridgeOutput, { recursive: true, force: true });
    fs.mkdirSync(bridgeOutput, { recursive: true });
    for (const name of ['plugins', 'local-plugins']) {
        const directory = path.join(source, name);
        if (fs.existsSync(directory)) {
            fs.cpSync(directory, path.join(bridgeOutput, name), { recursive: true });
        }
    }
    if (desktopFurigana) {
        copyFuriganaResources();
    }
    const result = await esbuild.build({
        entryPoints: [path.join(source, 'worker.cjs')],
        outfile: path.join(bridgeOutput, 'worker.cjs'),
        absWorkingDir: source,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: mobileRuntime ? 'node18' : 'node22',
        define: { 'process.env.RHINE_DESKTOP_FURIGANA': desktopFurigana ? '"1"' : '"0"' },
        logLevel: 'warning',
        logOverride: { 'require-resolve-not-external': 'silent' },
        // 压缩 Android APK 内的 worker，沿用空白和语法压缩选项。
        minifyWhitespace: androidRuntime,
        minifySyntax: androidRuntime,
        plugins: [...(mobileRuntime ? [require('./mobile-bridge-plugin.cjs')(webApisFile, '')] : [])],
    });
    failOnDynamicRequires(result);
    await esbuild.build({
        entryPoints: [path.join(source, 'plugin-control-cli.cjs')],
        outfile: path.join(bridgeOutput, 'plugin-control-cli.cjs'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: mobileRuntime ? 'node18' : 'node22',
        plugins: mobileRuntime ? [require('./mobile-bridge-plugin.cjs')(webApisFile)] : [],
    });
    const size = fs.statSync(path.join(bridgeOutput, 'worker.cjs')).size;
    console.log(`Bridge bundle: ${(size / 1024 / 1024).toFixed(2)} MB`);
}

main().catch((error) => {
    console.error(error.message);
    process.exit(1);
});
