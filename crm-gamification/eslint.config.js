// Lint del código del servidor y las pruebas (la interfaz de un solo archivo, public/index.html, se valida con
// las pruebas de navegador y axe). Reglas recomendadas de TypeScript; las desactivadas se explican.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/*', '!src/**', '!test/**', '!scripts/**', '!eslint.config.js', '!playwright.config.ts', 'node_modules/**', 'test/.tmp/**', 'dist/**', 'test-results/**', 'integrations/**', 'public/**', 'contracts/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts', 'test/**/*.ts', 'scripts/**/*.{ts,mjs}', 'eslint.config.js', 'playwright.config.ts'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', URL: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly', fetch: 'readonly', Buffer: 'readonly', crypto: 'readonly', structuredClone: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly', AbortController: 'readonly', Response: 'readonly', Request: 'readonly', Headers: 'readonly', globalThis: 'readonly', document: 'readonly', window: 'readonly', queueMicrotask: 'readonly', performance: 'readonly', Intl: 'readonly' } },
    rules: {
      // los adaptadores reciben cuerpos JSON sin tipo y las pruebas fuerzan formas inválidas a propósito
      '@typescript-eslint/no-explicit-any': 'off',
      // en TypeScript los nombres no definidos los detecta el compilador (npm run typecheck)
      'no-undef': 'off',
      // `cond ? a() : b()` y `x && f()` como instrucción son un estilo del proyecto
      '@typescript-eslint/no-unused-expressions': ['error', { allowTernary: true, allowShortCircuit: true }],
      // `_x` marca un parámetro o desestructuración que se ignora a propósito
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
);
