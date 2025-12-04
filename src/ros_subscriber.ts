import *  as ROSLIB from 'roslib';

// Optional: type for ROS image message (minimal)
type RosImageMsg = {
    header: any;
    height: number;
    width: number;
    encoding: string;
    is_bigendian: number;
    step: number;
    data: string | Uint8Array; // roslibjs can give string or Uint8Array
};

type ImageAnalysisMsg = {
    [key: string]: string;
};

class RosService extends EventTarget {
    private ros: ROSLIB.Ros;
    private positionListener: ROSLIB.Topic;
    private imageListener: ROSLIB.Topic;
    private analysisListener: ROSLIB.Topic;
    private imageListenerTwo: ROSLIB.Topic;      // NEW
    private analysisListenerTwo: ROSLIB.Topic;   // NEW


    // whitelist of child_frame_id values we care about
    private readonly allowedFrames = new Set<string>([
        'tom',
        'droneOne',
        'CarterTom',
        'droneTwo',
        'jerry',
        'CarterJerry',
    ]);

    constructor() {
        super();
        this.ros = new ROSLIB.Ros({
            url: 'ws://localhost:9090'
        });

        this.ros.on('connection', () => {
            console.log('Connected to websocket server.');
        });

        this.positionListener = new ROSLIB.Topic({
            ros: this.ros,
            name: '/tf',
            messageType: 'tf2_msgs/msg/TFMessage'
        });

        this.positionListener.subscribe((msg: any) => {
            // msg.transforms: geometry_msgs/TransformStamped[]
            const transforms = msg.transforms || [];

            // Build a dictionary: { [agentName]: { x, y, z } }
            const agents: Record<string, { x: number; y: number; z: number }> = {};

            transforms.forEach((t: any) => {
                if (
                    !t ||
                    !t.child_frame_id ||
                    !t.transform ||
                    !t.transform.translation
                ) {
                    return;
                }

                // filter: only keep specific agents
                if (!this.allowedFrames.has(t.child_frame_id)) {
                    return;
                }

                const { x, y, z } = t.transform.translation;
                agents[t.child_frame_id] = { x, y, z }; // meters
            });

            // Nothing to emit
            if (Object.keys(agents).length === 0) {
                return;
            }

            // Emit one event per TF message with the whole dictionary
            this.dispatchEvent(new CustomEvent('agentPositions', {
                detail: agents
            }));
        });

        // Camera 1: subscribe to image topic
        this.imageListener = new ROSLIB.Topic({
            ros: this.ros,
            name: 'processed_image_one',
            messageType: 'sensor_msgs/msg/Image'
        });

        this.imageListener.subscribe((msg: RosImageMsg) => {
            this.dispatchEvent(new CustomEvent<RosImageMsg>('cameraImageOne', {
                detail: msg
            }));
        });

        // Camera 1: image analysis
        this.analysisListener = new ROSLIB.Topic({
            ros: this.ros,
            name: 'image_analysis_one',
            messageType: 'std_msgs/msg/String'
        });

        this.analysisListener.subscribe((msg: ImageAnalysisMsg) => {
            console.log('image_analysis_one message:', msg);
            this.dispatchEvent(new CustomEvent<ImageAnalysisMsg>('imageAnalysis', {
                detail: msg
            }));
        });

        // Camera 2: subscribe to image topic
        this.imageListenerTwo = new ROSLIB.Topic({
            ros: this.ros,
            name: 'processed_image_two',
            messageType: 'sensor_msgs/msg/Image'
        });

        this.imageListenerTwo.subscribe((msg: RosImageMsg) => {
            this.dispatchEvent(new CustomEvent<RosImageMsg>('cameraImageTwo', {
                detail: msg
            }));
        });

        // Camera 2: image analysis
        this.analysisListenerTwo = new ROSLIB.Topic({
            ros: this.ros,
            name: 'image_analysis_two',
            messageType: 'std_msgs/msg/String'
        });

        this.analysisListenerTwo.subscribe((msg: ImageAnalysisMsg) => {
            console.log('image_analysis_two message:', msg);
            this.dispatchEvent(new CustomEvent<ImageAnalysisMsg>('imageAnalysisTwo', {
                detail: msg
            }));
        });
    }
}

export default RosService;