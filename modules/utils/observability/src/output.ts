export type Output = (text: string) => void;
export const discardOutput: Output = () => {};
export function newMemoryOutput() {
    const chunks: string[] = [];
    return {write: (text: string) => { chunks.push(text); }, read: () => chunks.join('')};
}
