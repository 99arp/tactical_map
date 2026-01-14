import RosService from './ros_subscriber';
import AgentVisualizer from './agent_visualizer';
import ImageVisualizer from './image_visualizer';


const rosService = new RosService();

const visualizer = new AgentVisualizer('visualizerCanvas', rosService);

// Camera 1
const imageVisOne = new ImageVisualizer('imageCanvasOne', rosService, 'cameraImageOne');

// Camera 2
const imageVisTwo = new ImageVisualizer('imageCanvasTwo', rosService, 'cameraImageTwo');

// Also wire analysis displays separately:
const analysisDisplayOne = document.getElementById('analysisDisplayOne') as HTMLDivElement;
const analysisDisplayTwo = document.getElementById('analysisDisplayTwo') as HTMLDivElement;

rosService.addEventListener('imageAnalysis', (ev: Event) => {
  const msg = (ev as CustomEvent<any>).detail;
  analysisDisplayOne.textContent = JSON.stringify(msg, null, 2);
});

rosService.addEventListener('imageAnalysisTwo', (ev: Event) => {
  const msg = (ev as CustomEvent<any>).detail;
  analysisDisplayTwo.textContent = JSON.stringify(msg, null, 2);
});

// Mission complete status circle
const missionStatusCircle = document.getElementById('missionStatusCircle') as HTMLSpanElement | null;

if (missionStatusCircle) {
  rosService.addEventListener('missionComplete', (ev: Event) => {
    const msg = (ev as CustomEvent<{ data: boolean }>).detail;
    if (msg && msg.data) {
      missionStatusCircle.classList.add('complete');
    } else {
      missionStatusCircle.classList.remove('complete');
    }
  });
}

const debugToggle = document.getElementById('debugToggle') as HTMLInputElement | null;
if (debugToggle) {
  debugToggle.addEventListener('change', () => {
    visualizer.setDebugMode(debugToggle.checked);
  });
}