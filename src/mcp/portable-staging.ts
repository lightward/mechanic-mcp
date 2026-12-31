import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import authoring from '../../vendor/authoring/engine.cjs';
import { reviewToken, type RegisterPair } from './authoring-session.js';
import { formReport, json, previewCase } from './portable-authoring.js';
import { AuthoringError, request, type AuthoringConfig } from './task-authoring-api.js';

const formSchema = z.strictObject({ json, cases: z.array(previewCase).min(1).max(20) });
const functionSchema = z.strictObject({ json });
const response = z.strictObject({
  shop: z.string(),
  definition: z.looseObject({}),
});
const savedSchema = z.strictObject({
  shop: z.string(), id: z.guid(), status: z.literal('saved'), active: z.literal(false),
});
type Kind = 'form' | 'function';
type Input = z.output<typeof formSchema> | z.output<typeof functionSchema>;

function checked(kind: Kind, input: Input) {
  const cases = 'cases' in input ? input.cases : undefined;
  const { definition, report } = kind === 'form'
    ? authoring.validateFormDraft(input.json, cases)
    : authoring.validateFunctionDraft(input.json);
  // The shared runtime withholds definition for unchecked cases, changed
  // expectations, webhook hints and resources that require shop selection.
  if (!definition || !report.valid || report.reselectResources || Object.hasOwn(definition, 'id')) {
    throw new AuthoringError('Use validate_' + kind + '_definition. Supply checked examples and remove existing IDs, webhook hints and shop resource selections.');
  }
  const original = JSON.parse(input.json);
  if (Object.hasOwn(original, 'id') || Object.hasOwn(original.definition, 'id') ||
      (kind === 'form' && definition.webhookId !== null) ||
      (kind === 'function' && !isDeepStrictEqual(original.definition.testCarts, definition.testCarts))) {
    throw new AuthoringError('Use a new portable definition and keep every original test cart intact.');
  }
  return { definition, report: kind === 'form' ? formReport(report) : report };
}

async function preview(config: AuthoringConfig, kind: Kind, input: Input, signal: AbortSignal) {
  const local = checked(kind, input);
  // Synthetic answers stay in this process. Saved Function carts belong
  // to the definition itself, so they must survive the entire round trip.
  const { review_token, ...data } = await request(config, kind, 'preview', { definition: local.definition }, signal);
  const { shop, definition } = response.parse(data);
  const token = reviewToken(review_token, data);
  const { id, ...builder } = definition;
  const form = kind === 'form';
  if ((form ? !z.guid().safeParse(id).success : Object.hasOwn(definition, 'id')) ||
      !isDeepStrictEqual(builder, local.definition)) {
    throw new AuthoringError('The staging definition changed. Check the returned settings and preview again.');
  }

  // Reconstruct the portable envelope from the API result. Form identity
  // and disconnected webhook state are API fields, never portable inputs.
  const { webhookId, ...fields } = builder;
  const envelope = form
    ? { format: 'mechanic/form', version: 1, definition: fields, webhook: null }
    : { format: 'mechanic/function', version: 1, definition: builder };
  const verified = checked(kind, { ...input, json: JSON.stringify(envelope) });
  if (!isDeepStrictEqual(verified, local)) {
    throw new AuthoringError('The normalized definition or its test results changed. Review and preview again.');
  }
  const review = { shop, definition, report: verified.report };
  const label = form ? 'Form' : 'Function';
  return {
    data: review,
    approval: {
      input,
      title: 'Save this inactive ' + label + ' draft',
      intro: [
        'Create a new inactive ' + label + ' draft in the staging shop ' + shop + '?',
        form ? 'No webhook will be connected and no responses will be submitted.' :
          'No checkout rule will be published. Example cart results do not verify this shop’s products.',
        ...(typeof verified.report.merchantReview === 'string' ? [verified.report.merchantReview] : []),
        'Review the exact settings and synthetic checks below.',
      ],
      review: 'cases' in input ? { ...review, cases: input.cases } : review,
      async save(signal: AbortSignal) {
        const body = { definition, review_token: token };
        const saved = savedSchema.parse(await request(config, kind, 'save', body, signal));
        if (form && saved.id !== id) {
          throw new AuthoringError('Unexpected saved Form ID. Check the shop before trying again.');
        }
        return saved;
      },
    },
  };
}

export function registerPortableStaging(register: RegisterPair, config: AuthoringConfig) {
  for (const kind of ['form', 'function'] as const) {
    const label = kind === 'form' ? 'Form' : 'Function';
    const tests = kind === 'form' ? 'separate synthetic cases with expectations' : 'embedded test carts with expectations';
    register({
      kind,
      schema: kind === 'form' ? formSchema : functionSchema,
      invalid: 'Provide a new portable ' + label + ' JSON string and ' + tests + '.',
      previewDescription: 'Check a new ' + label + ' locally and review the staging definition. Include ' + tests + '. No publication or activation.',
      saveName: 'save_' + kind + '_draft',
      saveDescription: 'Ask a person to save a new inactive ' + label + ' draft. Use exactly the same arguments as the last preview_' + kind + '. Never retry automatically.',
      preview: (input, signal) => preview(config, kind, input, signal),
    });
  }
}
