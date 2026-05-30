/**
 * Agent Card Adapter
 * 
 * Transforms simplified user input into a complete A2A AgentCard
 * following the official A2A Protocol specification (v1.0)
 */

interface SimplifiedAgentInput {
  name: string;
  description: string;
  skills: Array<{
    name: string;
    description: string;
    tags: string[];
    examples: string[];
  }>;
}

interface AgentCard {
  name: string;
  description: string;
  supportedInterfaces: Array<{
    url: string;
    protocolBinding: string;
    protocolVersion: string;
    tenant?: string;
  }>;
  version: string;
  capabilities: {
    streaming: boolean;
    pushNotifications: boolean;
    extendedAgentCard: boolean;
    extensions?: Array<{
      uri: string;
      description?: string;
      required?: boolean;
    }>;
  };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: Array<{
    id: string;
    name: string;
    description: string;
    tags: string[];
    examples: string[];
    inputModes?: string[];
    outputModes?: string[];
  }>;
  provider: {
    organization: string;
    url: string;
  };
  documentationUrl?: string;
  iconUrl?: string;
}

/**
 * Configuration for agent infrastructure
 * These can be environment variables or config file in production
 */
const AGENT_CONFIG = {
  // Base URL where agents will be deployed
  baseUrl: process.env.AGENT_BASE_URL || 'https://agents.construct.example.com',
  
  // Organization info
  organization: process.env.AGENT_ORGANIZATION || 'Construct AI',
  organizationUrl: process.env.AGENT_ORG_URL || 'https://construct.example.com',
  
  // Protocol settings
  protocolBinding: 'HTTP+JSON', // or 'JSONRPC', 'GRPC'
  protocolVersion: '1.0',
  
  // Default capabilities
  defaultCapabilities: {
    streaming: false,
    pushNotifications: false,
    extendedAgentCard: false,
  },
  
  // Default media types
  defaultInputModes: ['text/plain', 'application/json'],
  defaultOutputModes: ['text/plain', 'application/json'],
  
  // Icon settings
  defaultIconUrl: 'https://construct.example.com/icons/adaptive-agent.png',
};

/**
 * Generates a URL-safe ID from a name
 */
function generateId(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '') // Remove special chars
    .replace(/\s+/g, '-')     // Replace spaces with hyphens
    .replace(/-+/g, '-')      // Replace multiple hyphens with single
    .replace(/^-|-$/g, '');   // Remove leading/trailing hyphens
}

/**
 * Generates a unique agent URL based on the agent name
 */
function generateAgentUrl(agentName: string): string {
  const agentId = generateId(agentName);
  return `${AGENT_CONFIG.baseUrl}/a2a/${agentId}/v1`;
}

/**
 * Generates documentation URL for the agent
 */
function generateDocumentationUrl(agentName: string): string {
  const agentId = generateId(agentName);
  return `${AGENT_CONFIG.organizationUrl}/docs/agents/${agentId}`;
}

/**
 * Transforms simplified user input into a complete AgentCard
 */
export function adaptToAgentCard(input: SimplifiedAgentInput): AgentCard {
  // Validate required fields
  if (!input.name || !input.description) {
    throw new Error('Agent name and description are required');
  }

  if (!input.skills || input.skills.length === 0) {
    throw new Error('At least one skill is required');
  }

  // Validate skills
  for (const skill of input.skills) {
    if (!skill.name || !skill.description) {
      throw new Error('Each skill must have a name and description');
    }
  }

  // Generate agent URL
  const agentUrl = generateAgentUrl(input.name);

  // Enrich skills with IDs
  const enrichedSkills = input.skills.map(skill => ({
    id: generateId(skill.name),
    name: skill.name,
    description: skill.description,
    tags: skill.tags || [],
    examples: skill.examples || [],
    // Use default input/output modes if not specified
    inputModes: AGENT_CONFIG.defaultInputModes,
    outputModes: AGENT_CONFIG.defaultOutputModes,
  }));

  // Construct the complete AgentCard
  const agentCard: AgentCard = {
    name: input.name,
    description: input.description,
    
    supportedInterfaces: [
      {
        url: agentUrl,
        protocolBinding: AGENT_CONFIG.protocolBinding,
        protocolVersion: AGENT_CONFIG.protocolVersion,
      },
    ],
    
    version: '1.0.0',
    
    capabilities: {
      ...AGENT_CONFIG.defaultCapabilities,
    },
    
    defaultInputModes: AGENT_CONFIG.defaultInputModes,
    defaultOutputModes: AGENT_CONFIG.defaultOutputModes,
    
    skills: enrichedSkills,
    
    provider: {
      organization: AGENT_CONFIG.organization,
      url: AGENT_CONFIG.organizationUrl,
    },
    
    documentationUrl: generateDocumentationUrl(input.name),
    iconUrl: AGENT_CONFIG.defaultIconUrl,
  };

  return agentCard;
}

/**
 * Validates the generated AgentCard against A2A spec requirements
 */
export function validateAgentCard(agentCard: AgentCard): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  // Required fields validation
  if (!agentCard.name) errors.push('Agent name is required');
  if (!agentCard.description) errors.push('Agent description is required');
  if (!agentCard.version) errors.push('Agent version is required');
  
  // Supported interfaces validation
  if (!agentCard.supportedInterfaces || agentCard.supportedInterfaces.length === 0) {
    errors.push('At least one supported interface is required');
  } else {
    agentCard.supportedInterfaces.forEach((iface, idx) => {
      if (!iface.url) errors.push(`Interface ${idx}: URL is required`);
      if (!iface.protocolBinding) errors.push(`Interface ${idx}: Protocol binding is required`);
      if (!iface.protocolVersion) errors.push(`Interface ${idx}: Protocol version is required`);
    });
  }

  // Capabilities validation
  if (!agentCard.capabilities) {
    errors.push('Capabilities object is required');
  }

  // Input/Output modes validation
  if (!agentCard.defaultInputModes || agentCard.defaultInputModes.length === 0) {
    errors.push('At least one default input mode is required');
  }
  if (!agentCard.defaultOutputModes || agentCard.defaultOutputModes.length === 0) {
    errors.push('At least one default output mode is required');
  }

  // Skills validation
  if (!agentCard.skills || agentCard.skills.length === 0) {
    errors.push('At least one skill is required');
  } else {
    agentCard.skills.forEach((skill, idx) => {
      if (!skill.id) errors.push(`Skill ${idx}: ID is required`);
      if (!skill.name) errors.push(`Skill ${idx}: Name is required`);
      if (!skill.description) errors.push(`Skill ${idx}: Description is required`);
      if (!skill.tags) errors.push(`Skill ${idx}: Tags array is required`);
    });
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Example usage and testing
 */
export function exampleUsage() {
  const simpleInput: SimplifiedAgentInput = {
    name: 'Data Analysis Assistant',
    description: 'An AI agent specialized in analyzing datasets, generating insights, and creating visualizations.',
    skills: [
      {
        name: 'Data Analysis',
        description: 'Analyzes structured and unstructured data to extract meaningful insights and patterns.',
        tags: ['data-analysis', 'statistics', 'insights'],
        examples: [
          'Analyze this CSV file and find trends',
          'What are the key metrics in this dataset?',
          'Identify outliers in the sales data',
        ],
      },
      {
        name: 'Report Generation',
        description: 'Creates comprehensive reports with charts, tables, and executive summaries.',
        tags: ['reporting', 'visualization', 'business-intelligence'],
        examples: [
          'Generate a monthly sales report',
          'Create an executive summary of Q1 performance',
          'Build a dashboard showing key KPIs',
        ],
      },
    ],
  };

  const agentCard = adaptToAgentCard(simpleInput);
  const validation = validateAgentCard(agentCard);

  return {
    input: simpleInput,
    output: agentCard,
    validation,
  };
}
