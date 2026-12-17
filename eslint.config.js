import js from '@eslint/js';

export default [
    {
        ignores: ['node_modules/**', 'locale/**'],
    },
    js.configs.recommended,
    {
        files: ['**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                console: 'readonly',
                global: 'readonly',
                globalThis: 'readonly',
                log: 'readonly',
                logError: 'readonly',
                TextDecoder: 'readonly',
                TextEncoder: 'readonly',
            },
        },
        rules: {
            'no-unused-vars': ['error', {
                varsIgnorePattern: '^_',
                argsIgnorePattern: '^_',
                caughtErrorsIgnorePattern: '^_',
            }],
            'no-empty': ['error', { allowEmptyCatch: true }],
            'eqeqeq': 'error',
            'no-var': 'error',
            'prefer-const': 'error',
            'no-shadow': 'error',
        },
    },
];
