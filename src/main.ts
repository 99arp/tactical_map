import RosService from './ros_subscriber';
import AgentVisualizer from './agent_visualizer';
import ImageVisualizer from './image_visualizer';


const rosService = new RosService();

const visualizer = new AgentVisualizer('visualizerCanvas', rosService);
const imageVisualizer = new ImageVisualizer('imageCanvasOne', rosService);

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
