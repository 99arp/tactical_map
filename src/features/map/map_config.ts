export type BaseMapId = 'outdoor' | 'nova';

const apiKey =
  'AAPKf43c6f6434c9422ba757e8b834f37befoUV-XyrY79myrfQpsuNXvojWSOSES3j5j-F1PkuFjHqyrHDFiaESgK5_CYcdlBd3';

const outdoorEnum = 'arcgis/outdoor';
const novaEnum = 'arcgis/nova';

const outdoorStyleUrl = `https://basemapstyles-api.arcgis.com/arcgis/rest/services/styles/v2/styles/${outdoorEnum}?token=${apiKey}`;
const novaStyleUrl = `https://basemapstyles-api.arcgis.com/arcgis/rest/services/styles/v2/styles/${novaEnum}?token=${apiKey}`;

export const baseMaps: { id: BaseMapId; label: string; styleUrl: string }[] = [
  { id: 'outdoor', label: 'ArcGIS Outdoor', styleUrl: outdoorStyleUrl },
  { id: 'nova', label: 'ArcGIS Nova', styleUrl: novaStyleUrl },
];

export const defaultBaseMapId: BaseMapId = 'outdoor';

export function getBaseMapStyle(id: BaseMapId): string {
  const found = baseMaps.find((baseMap) => baseMap.id === id);
  return found ? found.styleUrl : outdoorStyleUrl;
}
