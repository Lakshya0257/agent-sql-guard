const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

export class SqlGuardConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqlGuardConfigError";
  }
}

export const assertIdentifier = (value: string, what: string) => {
  if (!IDENTIFIER.test(value)) {
    throw new SqlGuardConfigError(`${what} "${value}" is not a plain identifier. Use letters, digits and underscores only.`);
  }
  return value;
};

export const quoteIdentifier = (value: string) => `"${value}"`;

export const qualified = (schema: string, name: string) => `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;

export const assertTypeName = (value: string) => {
  if (!/^[A-Za-z_][A-Za-z0-9_ ]{0,62}$/.test(value)) {
    throw new SqlGuardConfigError(`Tenant id type "${value}" is not a plain type name, for example uuid, text or bigint.`);
  }
  return value;
};
