//// filepath: /home/qnc/tactical-map/src/agent_type_guesser.ts

type AgentType = 'drone' | 'robot' | 'human';

class AgentTypeGuesser {
    private readonly dronePatterns = ['drone'];
    private readonly robotPatterns = ['carter'];

    /**
     * Guess agent type from name (case-insensitive)
     * @param name Agent name
     * @returns 'drone', 'robot', or 'human'
     */
    guess(name: string): AgentType {
        if (!name || typeof name !== 'string') return 'human';

        const lowerName = name.toLowerCase().trim();

        // Check drone patterns
        if (this.dronePatterns.some(pattern => lowerName.startsWith(pattern))) {
            return 'drone';
        }

        // Check robot patterns
        if (this.robotPatterns.some(pattern => lowerName.startsWith(pattern))) {
            return 'robot';
        }

        // Default to human
        return 'human';
    }

    /**
     * Add custom drone pattern
     */
    addDronePattern(pattern: string): void {
        if (pattern && !this.dronePatterns.includes(pattern.toLowerCase())) {
            this.dronePatterns.push(pattern.toLowerCase());
        }
    }

    /**
     * Add custom robot pattern
     */
    addRobotPattern(pattern: string): void {
        if (pattern && !this.robotPatterns.includes(pattern.toLowerCase())) {
            this.robotPatterns.push(pattern.toLowerCase());
        }
    }
}

export default AgentTypeGuesser;