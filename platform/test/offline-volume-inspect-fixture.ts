// Shared Docker responses for both the host lifecycle and the mount ownership tests.
import { anonymous, DS_PATHS } from './deploy-backup-fixture.ts';

export function serverMounts() {
  return DS_PATHS.map((Destination) => ({
    Name: anonymous(Destination),
    Destination,
    Source: '/vol/' + anonymous(Destination),
    RW: true,
    Type: 'volume',
    Driver: 'local',
  }));
}

export function localVolume(name: string, labels: Record<string, string>, generation = 0) {
  return {
    Name: name,
    Mountpoint: '/vol/' + name,
    Driver: 'local',
    Scope: 'local',
    Options: null,
    CreatedAt: new Date(Date.UTC(2026, 11, 25, 4, 0, generation)).toISOString(),
    Labels: labels,
  };
}

interface Resource {
  kind: string;
  name: string;
  labels: Record<string, string>;
  anonymous?: string[];
}

export function createServer(
  add: (resource: Resource) => void,
  labels: Record<string, string>,
  drill: boolean,
) {
  const names = drill ? serverMounts().map((m) => m.Name) : ['ds-anon'];
  add({
    kind: 'container',
    name: 'dsh-team-documentserver',
    labels: { ...labels, 'com.docker.compose.service': 'documentserver' },
    anonymous: names,
  });
  for (const name of names)
    add({ kind: 'volume', name, labels: { 'com.docker.volume.anonymous': '' } });
}

export function projectServer(entry: Resource & { id: string }) {
  return [
    entry.id,
    '/' + entry.name,
    entry.labels['com.docker.compose.project'],
    entry.labels['com.docker.compose.service'],
    serverMounts(),
  ];
}
