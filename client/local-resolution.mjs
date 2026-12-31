import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
export default {
  name: 'node-resolution',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      if (args.path === 'three')
        return { path: resolve('node_modules/three/build/three.module.js'), namespace: 'source' };
      const req = createRequire(args.importer || resolve('build.mjs'));
      for (const ext of ['', '.jsx', '.ts'])
        try {
          return { path: req.resolve((args.importer ? '' : './') + args.path + ext), namespace: 'source' };
        } catch {}
      throw Error(args.path);
    });
    b.onLoad({ filter: /.*/, namespace: 'source' }, ({ path }) => ({
      contents: readFileSync(path, 'utf8'),
      loader: path.endsWith('.json') ? 'json' : path.endsWith('.ts') ? 'ts' : 'jsx',
    }));
  },
};
