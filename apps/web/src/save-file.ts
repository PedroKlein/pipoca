// Hands the browser a file to save under the name.
export function saveFile(content: Blob, name: string): void {
  const link = document.createElement("a");

  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}
