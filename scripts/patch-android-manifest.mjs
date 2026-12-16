#!/usr/bin/env node
/**
 * Agrega al AndroidManifest el intent-filter del deep link de Google
 * (flujo nativo PKCE en la APK "Sophie POS Web", ver src/lib/nativeOAuth.ts)
 * y el permiso de cámara para el lector de código de barras de SOPHIE PHONE
 * (getUserMedia en el WebView lo exige; sin él, la cámara nunca abre).
 * También sube versionCode/versionName en android/app/build.gradle a un
 * valor creciente por fecha, para que instalar encima sí actualice.
 *
 * Lo usa el workflow de GitHub Actions DESPUÉS de `npx cap sync android`,
 * porque `android/` no vive en el repo: se regenera en cada build y el
 * intent-filter se perdería si se editara a mano.
 *
 * Uso: node scripts/patch-android-manifest.mjs [ruta-al-AndroidManifest.xml]
 * (por defecto: android/app/src/main/AndroidManifest.xml, desde la raíz del repo)
 *
 * Idempotente: si el scheme ya está en MainActivity, no hace nada.
 * Si no encuentra MainActivity, termina con exit 1 y un mensaje claro.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SCHEME = 'com.modassophie.pos.webview'
const MANIFEST = process.argv[2] ?? 'android/app/src/main/AndroidManifest.xml'

const INTENT_FILTER = `        <intent-filter>
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.DEFAULT" />
            <category android:name="android.intent.category.BROWSABLE" />
            <data android:scheme="${SCHEME}" android:host="auth" android:pathPrefix="/callback" />
        </intent-filter>
`

let xml
try {
  xml = readFileSync(MANIFEST, 'utf8')
} catch {
  console.error(`No se encontró el AndroidManifest en ${MANIFEST}. ¿Se ejecutó 'npx cap sync android' antes?`)
  process.exit(1)
}

// Localiza el bloque <activity ... MainActivity ...>...</activity>.
const nameMatch = xml.match(/android:name="[^"]*\.MainActivity"/)
if (!nameMatch || nameMatch.index === undefined) {
  console.error('No se encontró la actividad MainActivity en el AndroidManifest.')
  process.exit(1)
}
const activityStart = xml.lastIndexOf('<activity', nameMatch.index)
const activityEnd = xml.indexOf('</activity>', nameMatch.index)
if (activityStart === -1 || activityEnd === -1) {
  console.error('No se encontró el bloque completo de MainActivity en el AndroidManifest.')
  process.exit(1)
}
const blockEnd = activityEnd + '</activity>'.length
const block = xml.slice(activityStart, blockEnd)

let patched = xml
if (block.includes(`android:scheme="${SCHEME}"`)) {
  console.log(`El deep link ${SCHEME}:// ya está en MainActivity.`)
} else {
  patched = xml.slice(0, activityEnd) + INTENT_FILTER + xml.slice(activityEnd)
  console.log(`Intent-filter del deep link ${SCHEME}://auth/callback agregado a MainActivity en ${MANIFEST}.`)
}

// Capacitor (BridgeWebChromeClient.onPermissionRequest) solo concede la
// captura de video al WebView si el manifiesto declara CAMERA **y**
// MODIFY_AUDIO_SETTINGS; con solo CAMERA deniega getUserMedia aunque el
// usuario haya activado el permiso en Ajustes (comprobado en teléfono
// 2026-12-16). Por eso van los dos.
const PERMISSIONS = [
  'android.permission.CAMERA',
  'android.permission.MODIFY_AUDIO_SETTINGS',
]
for (const permission of PERMISSIONS) {
  if (patched.includes(permission)) {
    console.log(`El permiso ${permission} ya está en el manifiesto.`)
    continue
  }
  const appStart = patched.indexOf('<application')
  if (appStart === -1) {
    console.error('No se encontró <application> en el AndroidManifest.')
    process.exit(1)
  }
  patched = patched.slice(0, appStart)
    + `    <uses-permission android:name="${permission}" />\n`
    + patched.slice(appStart)
  console.log(`Permiso ${permission} agregado a ${MANIFEST}.`)
}

// Meta-data que pide el plugin ML Kit de escaneo (@capacitor-mlkit/
// barcode-scanning) dentro de <application>: declara la dependencia del
// modelo de códigos de barras para que Play Services lo tenga listo.
const MLKIT_META = '        <meta-data android:name="com.google.mlkit.vision.DEPENDENCIES" android:value="barcode_ui" />\n'
if (patched.includes('com.google.mlkit.vision.DEPENDENCIES')) {
  console.log('El meta-data de ML Kit ya está en el manifiesto.')
} else {
  const appEnd = patched.indexOf('</application>')
  if (appEnd === -1) {
    console.error('No se encontró </application> en el AndroidManifest.')
    process.exit(1)
  }
  patched = patched.slice(0, appEnd) + MLKIT_META + patched.slice(appEnd)
  console.log(`Meta-data de ML Kit agregado a ${MANIFEST}.`)
}

if (patched !== xml) writeFileSync(MANIFEST, patched, 'utf8')

// versionCode creciente por fecha: la plantilla de Capacitor siempre
// compila con versionCode 1, y al instalar encima una APK con el mismo
// versionCode Android puede no actualizar el binario (sospecha de que el
// teléfono de Cesar seguía con la APK vieja sin MODIFY_AUDIO_SETTINGS
// aunque "instaló" la nueva, 2026-12-16). Segundos desde epoch cabe en el
// máximo de Android (2,100,000,000) hasta 2036. versionName legible con
// la fecha/hora de compilación para poder confirmar en Ajustes qué APK
// quedó instalada.
const BUILD_GRADLE = join(dirname(MANIFEST), '..', '..', 'build.gradle')
let gradle
try {
  gradle = readFileSync(BUILD_GRADLE, 'utf8')
} catch {
  console.error(`No se encontró el build.gradle de la app en ${BUILD_GRADLE}. ¿Se ejecutó 'npx cap sync android' antes?`)
  process.exit(1)
}
const now = new Date()
const pad = (n) => String(n).padStart(2, '0')
const versionCode = Math.floor(now.getTime() / 1000)
const versionName = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())}.${pad(now.getHours())}${pad(now.getMinutes())}`
if (!/versionCode\s*=?\s*\d+/.test(gradle) || !/versionName\s*=?\s*["'][^"']*["']/.test(gradle)) {
  console.error(`No se encontraron versionCode/versionName en ${BUILD_GRADLE}; no se puede subir la versión de la APK.`)
  process.exit(1)
}
const patchedGradle = gradle
  .replace(/versionCode\s*=?\s*\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\s*=?\s*["'][^"']*["']/, `versionName "${versionName}"`)
writeFileSync(BUILD_GRADLE, patchedGradle, 'utf8')
console.log(`Versión de la APK subida en ${BUILD_GRADLE}: versionCode ${versionCode}, versionName ${versionName}.`)
