import promise from 'eslint-plugin-promise';

// Promise rules only (eslint-plugin-promise recommended); layer rules live in
// .dependency-cruiser.cjs, and there is no formatter.
export default [
    { ignores: ['node_modules/', 'coverage/', 'docs/'] },
    {
        files: ['**/*.js'],
        languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
        ...promise.configs['flat/recommended'],
        rules: {
            ...promise.configs['flat/recommended'].rules,
            // asyncHandler hands a rejection to Express's next(); that is the intent.
            'promise/no-callback-in-promise': ['warn', { exceptions: ['next'] }]
        }
    }
];
