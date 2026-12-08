import { defineConfig } from '@rslib/core'
export default defineConfig({
  source: { entry: { index: './src/index.ts', cli: './src/cli.ts' } },
  lib: [{ format: 'esm', dts: true, syntax: 'es2022' }],
  output: { target: 'node' },
})
