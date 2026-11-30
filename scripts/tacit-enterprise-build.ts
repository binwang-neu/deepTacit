import { defineConfig, type UserConfig } from 'tsdown'

export default defineConfig(['oa', 'erp'].map((connector): UserConfig => ({
  entry: { index: '../src/enterprise/' + connector + '-plugin.ts', 'mcp-server': '../src/enterprise/server.ts' },
  outDir: '../plugins/enterprise-' + connector + '/lib',
  format: 'esm', fixedExtension: false, platform: 'node', target: 'es2024', clean: true, dts: false,
  deps: { neverBundle: ['zod', /^@modelcontextprotocol\//] },
})))
