const js = require('@eslint/js')
const globals = require('globals')

module.exports = [
    { ignores: ['out/**', 'node_modules/**'] },
    js.configs.recommended,
    {
        // Proceso principal, preload, configuración y tests: CommonJS en Node.
        files: ['app/*.js', 'test/**/*.js', 'build/**/*.js', '*.config.js'],
        languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: { ...globals.node } },
        rules: {
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
        },
    },
    {
        // Interfaz: scripts clásicos que comparten el ámbito global (sin módulos),
        // así que las funciones de un archivo se usan desde otro.
        files: ['app/renderer/**/*.js'],
        languageOptions: {
            ecmaVersion: 2024,
            sourceType: 'script',
            globals: { ...globals.browser, gitwise: 'readonly', module: 'readonly' },
        },
        rules: {
            'no-undef': 'off',
            'no-unused-vars': 'off',
            'no-redeclare': 'off',
        },
    },
]
