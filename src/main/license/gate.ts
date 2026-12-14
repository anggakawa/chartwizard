// What the Pro Research add-on unlocks. Imports no `electron`: the IPC handlers apply it on the main-process side.
export class ProRequiredError extends Error {
  constructor() {
    super('This requires the Chartwizard Pro Research add-on.');
    this.name = 'ProRequiredError';
  }
}

export function requirePro(isPro: boolean): void {
  if (!isPro) throw new ProRequiredError();
}
