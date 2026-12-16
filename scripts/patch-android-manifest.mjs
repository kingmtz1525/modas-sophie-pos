#!/usr/bin/env node
/**
 * Agrega al AndroidManifest el intent-filter del deep link de Google
 * (flujo nativo PKCE en la APK "Sophie POS Web", ver src/lib/nativeOAuth.ts)
 * y el permiso de cámara para el lector de código de barras de SOPHIE PHONE
 * (getUserMedia en el WebView lo exige; sin él, la cámara nunca abre).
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

if (patched !== xml) writeFileSync(MANIFEST, patched, 'utf8')
