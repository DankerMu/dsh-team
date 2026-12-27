import { fileURLToPath } from 'node:url';
import { includeIgnoreFile } from '@eslint/compat';
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { constraintNumber, forbiddenSuffixPatterns } from './scripts/constraints.mjs';

// Thresholds and naming patterns come from constraints.yaml; do not hardcode them here.
const maxFileLines = constraintNumber('size_limits', 'max_file_lines');
const maxComplexity = constraintNumber('size_limits', 'max_complexity');
const maxFunctionLines = constraintNumber('size_limits', 'max_function_lines');
const [snakeSuffix, pascalSuffix] = forbiddenSuffixPatterns();

// Preserve the general deadline rule in the two more specific deployment tests too.
const bareDeadline = {
  selector:
    "VariableDeclarator > BinaryExpression[operator='+'][left.callee.object.name='Date'][left.callee.property.name='now'][right.type='Literal']",
  message:
    'Bare integration-test deadline: derive it from the case budget (dev-watch caseEnd - CLEANUP_MS, custody CASE_MS - RESERVE_MS); otherwise use a named constant commented with its relation to the case timeout (#630).',
};

export default tseslint.config(
  includeIgnoreFile(fileURLToPath(new URL('.gitignore', import.meta.url))),
  {
    // docs/ and verify/ are registered in constraints.yaml `exemptions`; schemas/ is generated.
    ignores: ['docs/**', 'verify/**', 'schemas/**'],
  },
  js.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'max-lines': ['error', { max: maxFileLines, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': [
        'error',
        { max: maxFunctionLines, skipBlankLines: true, skipComments: true },
      ],
      complexity: ['error', maxComplexity],
      // Server code logs through the Fastify/pino logger so redaction always applies.
      'no-console': 'error',
    },
  },
  {
    // DSH serves this dependency-free artifact as a classic browser script.
    files: ['plugins/*/client.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['platform/web/{src,test}/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [...tseslint.configs.strictTypeChecked, ...tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'default',
          format: ['camelCase', 'PascalCase', 'UPPER_CASE'],
          leadingUnderscore: 'allow',
          custom: { regex: snakeSuffix, match: false },
        },
        {
          selector: 'typeLike',
          format: ['PascalCase'],
          custom: { regex: pascalSuffix, match: false },
        },
        // HTTP headers, JSON Schema keywords and env variable names are external spellings.
        { selector: ['objectLiteralProperty', 'typeProperty'], format: null },
      ],
    },
  },
  {
    // Test suites nest many cases in one describe callback; the limit targets production code.
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.test.mjs'],
    rules: { 'max-lines-per-function': 'off' },
  },
  {
    files: ['platform/test/**/*.integration.test.ts'],
    rules: { 'no-restricted-syntax': ['error', bareDeadline] },
  },
  {
    files: ['platform/test/{deploy-import-script,document-server-net-script}.integration.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        bareDeadline,
        {
          selector:
            "CallExpression:matches([callee.name='it'],[callee.callee.object.name='it'][callee.callee.property.name='each']):not([arguments.2.name='CASE_TIMEOUT_MS'])",
          message: 'Deployment script test needs an explicit CASE_TIMEOUT_MS budget (#910).',
        },
      ],
    },
  },
  prettier,
);
