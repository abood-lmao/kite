import hello from './hello.kite?raw';

const files = import.meta.glob<string>('../../examples/*.kite', { query: '?raw', import: 'default', eager: true });

export interface Example {
  name: string;
  source: string;
}

export const EXAMPLES: Example[] = [
  { name: 'hello', source: hello },
  ...Object.entries(files)
    .map(([path, source]) => ({ name: path.slice(path.lastIndexOf('/') + 1, -'.kite'.length), source }))
    .sort((a, b) => a.name.localeCompare(b.name)),
];
