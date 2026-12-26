import 'dotenv/config';
import * as joi from 'joi';

interface EnvVars {
  PORT: number;
  DATABASE_URL: string;
  JWT_SECRET: string;
  NODE_ENV: string;
  APP_DEBUG?: boolean;
  SUPERADMIN_API_KEY?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  CORS_ORIGINS?: string;
}

const envsSchema = joi
  .object({
    PORT: joi.number().required(),
    DATABASE_URL: joi.string().required(),
    JWT_SECRET: joi.string().required(),
    NODE_ENV: joi
      .string()
      .valid('development', 'production', 'test')
      .default('development'),
    // Si no se define, se muestra el detalle solo fuera de producción
    APP_DEBUG: joi
      .boolean()
      .truthy('true', '1')
      .falsy('false', '0')
      .optional(),
    SUPERADMIN_API_KEY: joi.string().min(16).optional(),
    RESEND_API_KEY: joi.string().optional(),
    EMAIL_FROM: joi.string().optional(),
    CORS_ORIGINS: joi.string().optional(),
  })
  .unknown(true);

const { error, value } = envsSchema.validate(process.env);

if (error) {
  throw new Error(`Config validation error: ${error.message}`);
}

const envVars: EnvVars = value;

export const envs = {
  port: envVars.PORT,
  databaseUrl: envVars.DATABASE_URL,
  jwtSecret: envVars.JWT_SECRET,
  nodeEnv: envVars.NODE_ENV,
  appDebug: envVars.APP_DEBUG ?? envVars.NODE_ENV !== 'production',
  superadminApiKey: envVars.SUPERADMIN_API_KEY,
  resendApiKey: envVars.RESEND_API_KEY,
  emailFrom: envVars.EMAIL_FROM ?? 'BioGestion <no-reply@nhowt.com>',
  corsOrigins: envVars.CORS_ORIGINS
    ? envVars.CORS_ORIGINS.split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
    : [],
};
