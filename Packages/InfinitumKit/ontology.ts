// repo/Packages/InfinitumKit/ontology.ts

/**
 * Basic Registry for Unity Ontology Layer
 */

export interface ObjectType<T = any> {
  id: string;
  name: string;
  schema: Record<string, any>;
  version: string;
}

export class Registry {
  private objectTypes = new Map<string, ObjectType>();

  registerObjectType(type: ObjectType) {
    this.objectTypes.set(type.id, type);
  }

  getObjectType(id: string): ObjectType | undefined {
    return this.objectTypes.get(id);
  }
}
