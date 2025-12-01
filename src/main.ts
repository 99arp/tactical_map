import RosService from './ros_subscriber';
import AgentVisualizer from './agent_visualizer';
import ImageVisualizer from './image_visualizer';


const rosService = new RosService();

const visualizer = new AgentVisualizer('visualizerCanvas', rosService);
const imageVisualizer = new ImageVisualizer('imageCanvas', rosService);