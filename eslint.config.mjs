import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

// AUD-16: linter del proyecto. Reglas base de JS y TypeScript; `any` solo
// avisa (el código lo usa en puntos controlados: errores de red y datos del
// servidor). `npm run lint` debe pasar en limpio y CI lo ejecuta en cada push.
// Los logos en base64 (src/assets) no se revisan: son datos generados, no código.
export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'public/**', 'scripts/**', 'src/assets/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // La app carga datos en efectos por diseño (cada pantalla trae sus
      // tablas al abrirse o al cambiar de negocio/sucursal); reescribir ese
      // patrón en todas las pantallas no vale el riesgo. El linter sigue
      // vigilando dependencias, reglas de hooks y componentes estáticos.
      'react-hooks/set-state-in-effect': 'off',
    },
  },
)
