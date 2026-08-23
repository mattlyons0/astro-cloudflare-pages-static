import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const staticCollection = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/staticCollection' }),
  schema: z.object({ name: z.string(), description: z.string().optional() }),
});

export const collections = { staticCollection };
