import type { Map as MapLibreMap } from 'maplibre-gl';
import droneSvg from '@mdi/svg/svg/quadcopter.svg?raw';
import humanSvg from '@mdi/svg/svg/account.svg?raw';
import robotSvg from '@mdi/svg/svg/robot-mower.svg?raw';

const AGENT_ICON_SIZE_PX = 24;
const AGENT_ICON_STROKE = '#081018';
const AGENT_ICON_STROKE_WIDTH = 0.9;

const AGENT_ICON_IDS = {
  drone: 'agent-icon-drone',
  human: 'agent-icon-human',
  robot: 'agent-icon-robot',
} as const;

const AGENT_ICON_SVGS = {
  drone: droneSvg,
  human: humanSvg,
  robot: robotSvg,
} as const;

const AGENT_ICON_COLORS = {
  drone: '#8cff66',
  human: '#6fd6ff',
  robot: '#ff8de1',
} as const;

function withIconStyling(svgMarkup: string, fillColor: string) {
  return svgMarkup.replace(
    '<svg ',
    `<svg fill="${fillColor}" stroke="${AGENT_ICON_STROKE}" stroke-width="${AGENT_ICON_STROKE_WIDTH}" stroke-linejoin="round" stroke-linecap="round" `,
  );
}

function buildSvgDataUrl(svgMarkup: string) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
}

function loadImage(src: string, width: number, height: number) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image(width, height);
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Failed to load map icon: ${src}`));
    image.src = src;
  });
}

export async function ensureAgentIcons(map: MapLibreMap) {
  await Promise.all(
    Object.entries(AGENT_ICON_SVGS).map(async ([agentType, svgMarkup]) => {
      const iconId = AGENT_ICON_IDS[agentType as keyof typeof AGENT_ICON_IDS];
      if (map.hasImage(iconId)) {
        return;
      }

      const image = await loadImage(
        buildSvgDataUrl(
          withIconStyling(
            svgMarkup,
            AGENT_ICON_COLORS[agentType as keyof typeof AGENT_ICON_COLORS],
          ),
        ),
        AGENT_ICON_SIZE_PX,
        AGENT_ICON_SIZE_PX,
      );
      if (!map.hasImage(iconId)) {
        map.addImage(iconId, image);
      }
    }),
  );
}

export function getAgentIconIdExpression() {
  return [
    'match',
    ['get', 'type'],
    'drone',
    AGENT_ICON_IDS.drone,
    'robot',
    AGENT_ICON_IDS.robot,
    'human',
    AGENT_ICON_IDS.human,
    AGENT_ICON_IDS.human,
  ] as any;
}
