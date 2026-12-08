let cloudFileUpdatedAt = 0;

export function getSyncCloudFileUpdatedAt(): number {
  return cloudFileUpdatedAt;
}

export function setSyncCloudFileUpdatedAt(timestamp: number): void {
  cloudFileUpdatedAt = timestamp;
}
