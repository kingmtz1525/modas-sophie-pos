#!/usr/bin/env node
/**
 * Agrega al AndroidManifest el intent-filter del deep link de Google
 * (flujo nativo PKCE en la APK "Sophie POS Web", ver src/lib/nativeOAuth.ts).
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

if (block.includes(`android:scheme="${SCHEME}"`)) {
  console.log(`El deep link ${SCHEME}:// ya está en MainActivity, no se cambió nada.`)
  process.exit(0)
}

const patched = xml.slice(0, activityEnd) + INTENT_FILTER + xml.slice(activityEnd)
writeFileSync(MANIFEST, patched, 'utf8')
console.log(`Intent-filter del deep link ${SCHEME}://auth/callback agregado a MainActivity en ${MANIFEST}.`)
