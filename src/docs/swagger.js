import swaggerUi from 'swagger-ui-express';
import { openapiSpec } from './openapi.js';
import { env } from '../config/env.js';

/**
 * Mounts the OpenAPI document and Swagger UI.
 *
 * The JSON document is always available (useful for client codegen); the
 * interactive UI is disabled in production so the API surface is not browsable
 * to the public unless explicitly enabled.
 */
export function mountApiDocs(app) {
  app.get('/api/v1/openapi.json', (_req, res) => res.json(openapiSpec));

  const enableUi = !env.isProduction || process.env.ENABLE_API_DOCS === 'true';
  if (enableUi) {
    app.use(
      '/api/v1/docs',
      swaggerUi.serve,
      swaggerUi.setup(openapiSpec, {
        customSiteTitle: 'KYAU Event API',
        swaggerOptions: { persistAuthorization: true },
      }),
    );
  }
}
