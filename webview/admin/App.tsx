/**
 * Adaptive Agent Admin Panel — Multi-step wizard for agent creation.
 *
 * Guided interface that walks users through creating an adaptive agent,
 * collecting only essential information in a user-friendly manner.
 */

import React, { useState, useCallback, useEffect } from 'react';
import './styles.css';

// Acquire VS Code API (only call once)
declare function acquireVsCodeApi(): {
  postMessage: (message: unknown) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
};

const vscode = acquireVsCodeApi();

type Step = 'identity' | 'instructions' | 'model' | 'intelligence' | 'build' | 'deploy';
type Provider = 'aws-bedrock' | 'azure' | 'openai' | 'anthropic' | 'vertex-ai';

interface StepContext {
  stepNumber?: string;
  stepName?: string;
  stepDescription?: string;
}

interface AgentConfig {
  name: string;
  description: string;
  instructions: string;
  provider: Provider;
  runtimeSecrets: {
    LLM_MODEL: string;
    LLM_API_KEY?: string;
    LLM_API_BASE?: string;
    AWS_ACCESS_KEY_ID?: string;
    AWS_SECRET_ACCESS_KEY?: string;
    AWS_REGION_NAME?: string;
    AZURE_API_KEY?: string;
    AZURE_API_BASE?: string;
    AZURE_API_VERSION?: string;
    OPENAI_API_KEY?: string;
    ANTHROPIC_API_KEY?: string;
  };
  skills: Array<{
    name: string;
    description: string;
    tags: string[];
    examples: string[];
  }>;
}

const QUICK_TEMPLATES = [
  {
    id: 'researcher',
    name: 'Researcher',
    icon: '🔍',
    instructions: 'You are a research assistant that helps users find and analyze information from various sources. You excel at synthesizing complex topics and providing well-structured summaries.',
  },
  {
    id: 'data-analyst',
    name: 'Data Analyst',
    icon: '📊',
    instructions: 'You are a data analysis expert that helps users understand datasets, identify patterns, and generate insights. You can create visualizations and statistical reports.',
  },
  {
    id: 'support',
    name: 'Support Agent',
    icon: '💬',
    instructions: 'You are a helpful customer support agent that assists users with their questions and issues. You are patient, empathetic, and solution-oriented.',
  },
  {
    id: 'custom',
    name: 'Custom',
    icon: '⚡',
    instructions: '',
  },
];

const App: React.FC = () => {
  const [currentStep, setCurrentStep] = useState<Step>('identity');
  const [agentCreated, setAgentCreated] = useState(false);
  const [createdAgentId, setCreatedAgentId] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [buildComplete, setBuildComplete] = useState(false);
  const [buildTriggered, setBuildTriggered] = useState(false);
  const [builtImageName, setBuiltImageName] = useState<string>('');
  const [agentPort, setAgentPort] = useState<number | undefined>(undefined);
  const [deployTriggered, setDeployTriggered] = useState(false);
  const [stepContext, setStepContext] = useState<StepContext | undefined>(undefined);
  const [config, setConfig] = useState<AgentConfig>({
    name: '',
    description: '',
    instructions: '',
    provider: 'aws-bedrock',
    runtimeSecrets: {
      LLM_MODEL: 'bedrock/anthropic.claude-3-sonnet-20240229-v1:0',
      AWS_ACCESS_KEY_ID: '',
      AWS_SECRET_ACCESS_KEY: '',
      AWS_REGION_NAME: 'us-east-1',
    },
    skills: [{
      name: '',
      description: '',
      tags: [],
      examples: [''],
    }],
  });

  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    vscode.postMessage({ type: 'ready' });

    const handleMessage = (event: MessageEvent) => {
      const message = event.data;
      if (message.type === 'agentCreated') {
        setAgentCreated(true);
        setCreatedAgentId(message.agent_id ?? '');
        setCurrentStep('build');
        setIsSubmitting(false);
      } else if (message.type === 'agentPort') {
        setAgentPort(message.agent_port as number);
      } else if (message.type === 'buildComplete') {
        // Real build-completion signal from ASL — unlocks the Deploy button.
        setBuildComplete(true);
        setBuildTriggered(false);
        setBuiltImageName(message.image_name ?? '');
        setErrors(prev => {
          const next = { ...prev };
          delete next.build;
          return next;
        });
      } else if (message.type === 'deployFailed') {
        // Deploy failed — re-enable the Deploy button and surface the error.
        setDeployTriggered(false);
        const serverErrors = message.errors as string[] | undefined;
        setErrors(prev => ({
          ...prev,
          deploy: serverErrors?.length ? serverErrors.join('. ') : 'Deploy failed',
        }));
      } else if (message.type === 'buildFailed') {
        // Build failed — keep Deploy gated and let the user retry from the Build step.
        setBuildComplete(false);
        setBuildTriggered(false);
        const serverErrors = message.errors as string[] | undefined;
        setErrors(prev => ({
          ...prev,
          build: serverErrors?.length ? serverErrors.join('. ') : 'Build failed',
        }));
      } else if (message.type === 'error') {
        setIsSubmitting(false);
        const serverErrors = message.errors as string[] | undefined;
        if (serverErrors?.length) {
          setErrors({ submit: serverErrors.join('. ') });
        }
      } else if (message.type === 'panelContext') {
        const incoming = (message.stepContext ?? {}) as Record<string, unknown>;
        const next: StepContext = {
          stepNumber: typeof incoming.stepNumber === 'string' ? incoming.stepNumber : undefined,
          stepName: typeof incoming.stepName === 'string' ? incoming.stepName : undefined,
          stepDescription:
            typeof incoming.stepDescription === 'string' ? incoming.stepDescription : undefined,
        };
        if (next.stepNumber || next.stepName || next.stepDescription) {
          setStepContext(next);
        } else {
          setStepContext(undefined);
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const validateStep = useCallback((step: Step): boolean => {
    const newErrors: Record<string, string> = {};

    if (step === 'identity') {
      if (!config.name.trim()) {
        newErrors.name = 'Agent name is required';
      }
      if (!config.description.trim()) {
        newErrors.description = 'Agent description is required';
      }
    } else if (step === 'instructions') {
      if (!config.instructions.trim()) {
        newErrors.instructions = 'Agent instructions are required';
      }
    } else if (step === 'model') {
      const { LLM_MODEL } = config.runtimeSecrets;
      
      // Model validation
      if (!LLM_MODEL.trim()) {
        newErrors.llmModel = 'Model name is required';
      } else if (!LLM_MODEL.includes('/')) {
        newErrors.llmModel = 'Model name must be in LiteLLM format (e.g., bedrock/model-name)';
      }
      
      // Provider-specific validation
      if (config.provider === 'aws-bedrock') {
        const { AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION_NAME } = config.runtimeSecrets;
        
        if (!AWS_ACCESS_KEY_ID?.trim()) {
          newErrors.awsAccessKey = 'AWS Access Key ID is required';
        } else if (AWS_ACCESS_KEY_ID.length < 16 || AWS_ACCESS_KEY_ID.length > 128) {
          newErrors.awsAccessKey = 'AWS Access Key ID must be between 16 and 128 characters';
        } else if (!/^[A-Z0-9]+$/.test(AWS_ACCESS_KEY_ID)) {
          newErrors.awsAccessKey = 'AWS Access Key ID must contain only uppercase letters and numbers';
        }
        
        if (!AWS_SECRET_ACCESS_KEY?.trim()) {
          newErrors.awsSecretKey = 'AWS Secret Access Key is required';
        } else if (AWS_SECRET_ACCESS_KEY.length !== 40) {
          newErrors.awsSecretKey = 'AWS Secret Access Key must be exactly 40 characters';
        } else if (!/^[A-Za-z0-9/+=]+$/.test(AWS_SECRET_ACCESS_KEY)) {
          newErrors.awsSecretKey = 'AWS Secret Access Key contains invalid characters';
        }
        
        if (!AWS_REGION_NAME?.trim()) {
          newErrors.awsRegion = 'AWS Region is required';
        }
      } else if (config.provider === 'azure') {
        const { AZURE_API_KEY, AZURE_API_BASE } = config.runtimeSecrets;
        
        if (!AZURE_API_KEY?.trim()) {
          newErrors.azureApiKey = 'Azure API Key is required';
        }
        
        if (!AZURE_API_BASE?.trim()) {
          newErrors.azureApiBase = 'Azure API Base URL is required';
        } else if (!AZURE_API_BASE.startsWith('https://')) {
          newErrors.azureApiBase = 'Azure API Base must be a valid HTTPS URL';
        }
      } else if (config.provider === 'openai') {
        const { OPENAI_API_KEY } = config.runtimeSecrets;
        
        if (!OPENAI_API_KEY?.trim()) {
          newErrors.openaiApiKey = 'OpenAI API Key is required';
        } else if (!OPENAI_API_KEY.startsWith('sk-')) {
          newErrors.openaiApiKey = 'OpenAI API Key must start with "sk-"';
        }
      } else if (config.provider === 'anthropic') {
        const { ANTHROPIC_API_KEY } = config.runtimeSecrets;
        
        if (!ANTHROPIC_API_KEY?.trim()) {
          newErrors.anthropicApiKey = 'Anthropic API Key is required';
        } else if (!ANTHROPIC_API_KEY.startsWith('sk-ant-')) {
          newErrors.anthropicApiKey = 'Anthropic API Key must start with "sk-ant-"';
        }
      }
      // vertex-ai typically uses application default credentials, no key validation needed
    } else if (step === 'intelligence') {
      config.skills.forEach((skill, index) => {
        if (!skill.name.trim()) {
          newErrors[`skills.${index}.name`] = 'Skill name is required';
        }
        if (!skill.description.trim()) {
          newErrors[`skills.${index}.description`] = 'Skill description is required';
        }
      });
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [config]);

  const handleNext = useCallback(() => {
    if (currentStep === 'identity' && validateStep('identity')) {
      setCurrentStep('instructions');
    } else if (currentStep === 'instructions' && validateStep('instructions')) {
      setCurrentStep('model');
    } else if (currentStep === 'model' && validateStep('model')) {
      setCurrentStep('intelligence');
    } else if (currentStep === 'intelligence' && validateStep('intelligence')) {
      // Submit agent creation, then move to build step
      handleSubmit();
    }
  }, [currentStep, validateStep, config]);

  const handlePrevious = useCallback(() => {
    if (currentStep === 'instructions') {
      setCurrentStep('identity');
    } else if (currentStep === 'model') {
      setCurrentStep('instructions');
    } else if (currentStep === 'intelligence') {
      setCurrentStep('model');
    } else if (currentStep === 'build') {
      setCurrentStep('intelligence');
    } else if (currentStep === 'deploy') {
      setCurrentStep('build');
    }
  }, [currentStep]);

  const handleSubmit = useCallback(() => {
    console.log('[AdminWebview] Submitting config:', config);
    setIsSubmitting(true);
    setErrors(prev => {
      const next = { ...prev };
      delete next.submit;
      return next;
    });

    // Build simplified config for adapter
    const simpleConfig = {
      name: config.name,
      description: config.description,
      instructions: config.instructions,
      runtime_secrets: config.runtimeSecrets,
      skills: config.skills.map(skill => ({
        name: skill.name || config.name,
        description: skill.description || config.instructions,
        tags: skill.tags,
        examples: skill.examples.filter(ex => ex.trim() !== ''),
      })),
    };

    vscode.postMessage({
      type: 'submitAdaptiveAgentConfig',
      config: simpleConfig,
    });
  }, [config]);

  const handleBuild = useCallback(() => {
    // Guard against rapid/double clicks firing duplicate build requests at the
    // backend. Reset by the 'buildComplete'/'buildFailed' signals so a retry is
    // still possible if the user comes back to this step.
    if (buildTriggered) {
      return;
    }
    console.log('[AdminWebview] Building agent:', createdAgentId);
    vscode.postMessage({
      type: 'buildAdaptiveAgent',
      agent_id: createdAgentId,
    });
    setBuildTriggered(true);
    // Advance to the final Deploy step. Deploy stays gated until the build
    // actually completes (the 'buildComplete' message sets buildComplete).
    setBuildComplete(false);
    setErrors(prev => {
      const next = { ...prev };
      delete next.build;
      return next;
    });
    setCurrentStep('deploy');
  }, [createdAgentId, buildTriggered]);

  const handleDeploy = useCallback(() => {
    console.log('[AdminWebview] Deploying agent:', createdAgentId);
    vscode.postMessage({
      type: 'deployAdaptiveAgent',
      agent_id: createdAgentId,
      image_name: builtImageName,
      agent_port: agentPort,
    });
    setDeployTriggered(true);
    setErrors(prev => {
      const next = { ...prev };
      delete next.deploy;
      return next;
    });
  }, [createdAgentId, builtImageName, agentPort]);

  const handleTest = useCallback(() => {
    console.log('[AdminWebview] Testing agent:', createdAgentId);
    vscode.postMessage({
      type: 'testAdaptiveAgent',
      agent_id: createdAgentId,
    });
  }, [createdAgentId]);

  const applyTemplate = useCallback((template: typeof QUICK_TEMPLATES[0]) => {
    setConfig(prev => ({
      ...prev,
      instructions: template.instructions,
    }));
  }, []);

  const addSkill = useCallback(() => {
    setConfig(prev => ({
      ...prev,
      skills: [...prev.skills, {
        name: '',
        description: '',
        tags: [],
        examples: [''],
      }],
    }));
  }, []);

  const removeSkill = useCallback((index: number) => {
    setConfig(prev => ({
      ...prev,
      skills: prev.skills.filter((_, i) => i !== index),
    }));
  }, []);

  const updateSkill = useCallback((index: number, field: 'name' | 'description' | 'tags', value: string | string[]) => {
    setConfig(prev => ({
      ...prev,
      skills: prev.skills.map((skill, i) => 
        i === index ? { ...skill, [field]: value } : skill
      ),
    }));
  }, []);

  const addExample = useCallback((skillIndex: number) => {
    setConfig(prev => ({
      ...prev,
      skills: prev.skills.map((skill, idx) => 
        idx === skillIndex ? { ...skill, examples: [...skill.examples, ''] } : skill
      ),
    }));
  }, []);

  const updateExample = useCallback((skillIndex: number, exampleIndex: number, value: string) => {
    setConfig(prev => ({
      ...prev,
      skills: prev.skills.map((skill, idx) => 
        idx === skillIndex ? {
          ...skill,
          examples: skill.examples.map((ex, i) => i === exampleIndex ? value : ex),
        } : skill
      ),
    }));
  }, []);

  const removeExample = useCallback((skillIndex: number, exampleIndex: number) => {
    setConfig(prev => ({
      ...prev,
      skills: prev.skills.map((skill, idx) => 
        idx === skillIndex ? {
          ...skill,
          examples: skill.examples.filter((_, i) => i !== exampleIndex),
        } : skill
      ),
    }));
  }, []);

  const getStepNumber = (step: Step): number => {
    return { identity: 1, instructions: 2, model: 3, intelligence: 4, build: 5, deploy: 6 }[step];
  };

  const progress = Math.round((getStepNumber(currentStep) / 6) * 100);

  return (
    <div className="wizard-container">
      <div className="wizard-sidebar">
        <div className="wizard-sidebar-header">
          <span className="setup-label">SETUP WIZARD</span>
        </div>

        <nav className="wizard-steps">
          <button
            className={`step-item ${currentStep === 'identity' ? 'active' : ''} ${getStepNumber(currentStep) > 1 ? 'completed' : ''}`}
            onClick={() => setCurrentStep('identity')}
          >
            <span className="step-number">1</span>
            <span className="step-label">Identity</span>
          </button>
          <button
            className={`step-item ${currentStep === 'instructions' ? 'active' : ''} ${getStepNumber(currentStep) > 2 ? 'completed' : ''}`}
            onClick={() => getStepNumber(currentStep) > 1 && setCurrentStep('instructions')}
            disabled={getStepNumber(currentStep) < 2}
          >
            <span className="step-number">2</span>
            <span className="step-label">Instructions</span>
          </button>
          <button
            className={`step-item ${currentStep === 'model' ? 'active' : ''} ${getStepNumber(currentStep) > 3 ? 'completed' : ''}`}
            onClick={() => getStepNumber(currentStep) > 2 && setCurrentStep('model')}
            disabled={getStepNumber(currentStep) < 3}
          >
            <span className="step-number">3</span>
            <span className="step-label">Model</span>
          </button>
          <button
            className={`step-item ${currentStep === 'intelligence' ? 'active' : ''} ${getStepNumber(currentStep) > 4 ? 'completed' : ''}`}
            onClick={() => getStepNumber(currentStep) > 3 && setCurrentStep('intelligence')}
            disabled={getStepNumber(currentStep) < 4}
          >
            <span className="step-number">4</span>
            <span className="step-label">Intelligence</span>
          </button>
          <button
            className={`step-item ${currentStep === 'build' ? 'active' : ''} ${getStepNumber(currentStep) > 5 ? 'completed' : ''}`}
            onClick={() => getStepNumber(currentStep) > 4 && setCurrentStep('build')}
            disabled={getStepNumber(currentStep) < 5}
          >
            <span className="step-number">5</span>
            <span className="step-label">Build</span>
          </button>
          <button
            className={`step-item ${currentStep === 'deploy' ? 'active' : ''}`}
            onClick={() => getStepNumber(currentStep) > 5 && setCurrentStep('deploy')}
            disabled={getStepNumber(currentStep) < 6}
          >
            <span className="step-number">6</span>
            <span className="step-label">Deploy</span>
          </button>
        </nav>

        <div className="wizard-sidebar-footer">
          <div className="sidebar-progress-row">
            <span className="sidebar-progress-label">Progress</span>
            <span className="sidebar-progress-count">{getStepNumber(currentStep)} of 6</span>
          </div>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${progress}%` }} />
          </div>
        </div>
      </div>

      <div className="wizard-content">
        <div className="wizard-breadcrumb">
          <span className="breadcrumb-item">Agents</span>
          <span className="breadcrumb-sep">/</span>
          <span className="breadcrumb-item">New agent</span>
          <span className="breadcrumb-sep">/</span>
          <span className="breadcrumb-item breadcrumb-active">
            {currentStep.charAt(0).toUpperCase() + currentStep.slice(1)}
          </span>
        </div>

        {(stepContext?.stepName || stepContext?.stepDescription || stepContext?.stepNumber) && (
          <div className="step-context-card">
            <div className="step-context-card__label">Configuring For Step</div>
            <div className="step-context-card__title">
              {stepContext.stepNumber ? `${stepContext.stepNumber} - ` : ''}
              {stepContext.stepName ?? 'Selected workflow step'}
            </div>
            {stepContext.stepDescription && (
              <p className="step-context-card__description">{stepContext.stepDescription}</p>
            )}
          </div>
        )}

        {currentStep === 'identity' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">STEP 1 — IDENTITY</span>
              <h1 className="step-title">Who is this agent?</h1>
              <p className="step-subtitle">Define how your agent presents itself across your workspace — its name and purpose.</p>
            </div>

            <div className="form-section">
              <div className="label-row">
                <label className="form-label">Agent Name <span className="required">*</span></label>
                <span className="form-hint">Visible to all users</span>
              </div>
              <input
                type="text"
                className="form-input"
                placeholder="E.g., Research Assistant, Data Analyst..."
                value={config.name}
                onChange={(e) => setConfig({ ...config, name: e.target.value })}
              />
              {errors.name && <span className="error-text">{errors.name}</span>}
            </div>

            <div className="form-section">
              <div className="label-row">
                <label className="form-label">Description <span className="required">*</span></label>
                <span className="form-hint">Used by the model to understand context</span>
              </div>
              <textarea
                className="form-textarea"
                placeholder="Describe what your agent does..."
                value={config.description}
                onChange={(e) => setConfig({ ...config, description: e.target.value })}
                rows={4}
                maxLength={300}
              />
              <span className="char-count">{config.description.length} / 300</span>
              {errors.description && <span className="error-text">{errors.description}</span>}
            </div>


          </div>
        )}

        {currentStep === 'instructions' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">STEP 2 — INSTRUCTIONS</span>
              <h1 className="step-title">How should it behave?</h1>
              <p className="step-subtitle">Tell your agent how to behave and what to prioritize</p>
            </div>

            <div className="form-section">
              <label className="form-label">Quick Templates</label>
              <div className="template-buttons">
                {QUICK_TEMPLATES.map((template) => (
                  <button
                    key={template.id}
                    className="template-button"
                    onClick={() => applyTemplate(template)}
                  >
                    <span className="template-icon">{template.icon}</span>
                    <span className="template-name">{template.name}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              <div className="label-row">
                <label className="form-label">
                  Agent Instructions <span className="required">*</span>
                </label>
              </div>
              <textarea
                className="form-textarea large"
                placeholder="Click to add instructions..."
                value={config.instructions}
                onChange={(e) => setConfig({ ...config, instructions: e.target.value })}
                rows={12}
              />
              {errors.instructions && <span className="error-text">{errors.instructions}</span>}
            </div>
          </div>
        )}

        {currentStep === 'model' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">STEP 3 — MODEL</span>
              <h1 className="step-title">How does it think?</h1>
              <p className="step-subtitle">Select your LLM provider and provide necessary credentials</p>
            </div>

            <div className="form-section">
              <label className="form-label">
                Select Provider <span className="required">*</span>
              </label>
              <div className="provider-grid">
                <button
                  className={`provider-card ${config.provider === 'aws-bedrock' ? 'selected' : ''}`}
                  onClick={() => {
                    setConfig({
                      ...config,
                      provider: 'aws-bedrock',
                      runtimeSecrets: {
                        LLM_MODEL: 'bedrock/anthropic.claude-3-sonnet-20240229-v1:0',
                        AWS_ACCESS_KEY_ID: '',
                        AWS_SECRET_ACCESS_KEY: '',
                        AWS_REGION_NAME: 'us-east-1',
                      }
                    });
                    setErrors({});
                  }}
                >
                  <span className="provider-icon">☁️</span>
                  <span className="provider-name">AWS Bedrock</span>
                </button>
                
                <button
                  className={`provider-card ${config.provider === 'azure' ? 'selected' : ''}`}
                  onClick={() => {
                    setConfig({
                      ...config,
                      provider: 'azure',
                      runtimeSecrets: {
                        LLM_MODEL: 'azure/my-deployment-name',
                        AZURE_API_KEY: '',
                        AZURE_API_BASE: '',
                        AZURE_API_VERSION: '2024-02-15-preview',
                      }
                    });
                    setErrors({});
                  }}
                >
                  <span className="provider-icon">🔷</span>
                  <span className="provider-name">Azure OpenAI</span>
                </button>
                
                <button
                  className={`provider-card ${config.provider === 'openai' ? 'selected' : ''}`}
                  onClick={() => {
                    setConfig({
                      ...config,
                      provider: 'openai',
                      runtimeSecrets: {
                        LLM_MODEL: 'openai/gpt-4o',
                        OPENAI_API_KEY: '',
                      }
                    });
                    setErrors({});
                  }}
                >
                  <span className="provider-icon">🤖</span>
                  <span className="provider-name">OpenAI</span>
                </button>
                
                <button
                  className={`provider-card ${config.provider === 'anthropic' ? 'selected' : ''}`}
                  onClick={() => {
                    setConfig({
                      ...config,
                      provider: 'anthropic',
                      runtimeSecrets: {
                        LLM_MODEL: 'anthropic/claude-3-5-sonnet-20241022',
                        ANTHROPIC_API_KEY: '',
                      }
                    });
                    setErrors({});
                  }}
                >
                  <span className="provider-icon">🧠</span>
                  <span className="provider-name">Anthropic</span>
                </button>
                
                <button
                  className={`provider-card ${config.provider === 'vertex-ai' ? 'selected' : ''}`}
                  onClick={() => {
                    setConfig({
                      ...config,
                      provider: 'vertex-ai',
                      runtimeSecrets: {
                        LLM_MODEL: 'vertex_ai/claude-3-5-sonnet@20241022',
                      }
                    });
                    setErrors({});
                  }}
                >
                  <span className="provider-icon">🔺</span>
                  <span className="provider-name">Vertex AI</span>
                </button>
              </div>
            </div>

            <div className="form-section">
              <label className="form-label">
                Model Name <span className="required">*</span>
              </label>
              <input
                type="text"
                className="form-input"
                placeholder={
                  config.provider === 'aws-bedrock' ? 'bedrock/anthropic.claude-3-sonnet-20240229-v1:0' :
                  config.provider === 'azure' ? 'azure/my-deployment-name' :
                  config.provider === 'openai' ? 'openai/gpt-4o' :
                  config.provider === 'anthropic' ? 'anthropic/claude-3-5-sonnet-20241022' :
                  'vertex_ai/claude-3-5-sonnet@20241022'
                }
                value={config.runtimeSecrets.LLM_MODEL}
                onChange={(e) => setConfig({ 
                  ...config, 
                  runtimeSecrets: { ...config.runtimeSecrets, LLM_MODEL: e.target.value }
                })}
              />
              {errors.llmModel && <span className="error-text">{errors.llmModel}</span>}
              <span className="field-hint">
                {config.provider === 'aws-bedrock' && 'LiteLLM model identifier with bedrock/ prefix'}
                {config.provider === 'azure' && 'Your Azure OpenAI deployment name with azure/ prefix'}
                {config.provider === 'openai' && 'OpenAI model name with openai/ prefix (e.g., openai/gpt-4o)'}
                {config.provider === 'anthropic' && 'Anthropic model with anthropic/ prefix'}
                {config.provider === 'vertex-ai' && 'Vertex AI model with vertex_ai/ prefix'}
              </span>
            </div>

            {config.provider === 'aws-bedrock' && (
              <div className="credentials-section">
                <h3 className="credentials-title">🔐 AWS Credentials</h3>
                <p className="credentials-subtitle">These credentials will be securely stored and used only by your agent</p>

                <div className="form-section">
                  <label className="form-label">
                    AWS Access Key ID <span className="required">*</span>
                  </label>
                  <input
                    type="password"
                    className="form-input"
                    placeholder="AKIAIOSFODNN7EXAMPLE"
                    value={config.runtimeSecrets.AWS_ACCESS_KEY_ID || ''}
                    onChange={(e) => setConfig({ 
                      ...config, 
                      runtimeSecrets: { ...config.runtimeSecrets, AWS_ACCESS_KEY_ID: e.target.value }
                    })}
                  />
                  {errors.awsAccessKey && <span className="error-text">{errors.awsAccessKey}</span>}
                </div>

                <div className="form-section">
                  <label className="form-label">
                    AWS Secret Access Key <span className="required">*</span>
                  </label>
                  <input
                    type="password"
                    className="form-input"
                    placeholder="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
                    value={config.runtimeSecrets.AWS_SECRET_ACCESS_KEY || ''}
                    onChange={(e) => setConfig({ 
                      ...config, 
                      runtimeSecrets: { ...config.runtimeSecrets, AWS_SECRET_ACCESS_KEY: e.target.value }
                    })}
                  />
                  {errors.awsSecretKey && <span className="error-text">{errors.awsSecretKey}</span>}
                </div>

                <div className="form-section">
                  <label className="form-label">
                    AWS Region <span className="required">*</span>
                  </label>
                  <select
                    className="form-input"
                    value={config.runtimeSecrets.AWS_REGION_NAME || 'us-east-1'}
                    onChange={(e) => setConfig({ 
                      ...config, 
                      runtimeSecrets: { ...config.runtimeSecrets, AWS_REGION_NAME: e.target.value }
                    })}
                  >
                    <option value="us-east-1">US East (N. Virginia) - us-east-1</option>
                    <option value="us-west-2">US West (Oregon) - us-west-2</option>
                    <option value="eu-west-1">Europe (Ireland) - eu-west-1</option>
                    <option value="eu-central-1">Europe (Frankfurt) - eu-central-1</option>
                    <option value="ap-southeast-1">Asia Pacific (Singapore) - ap-southeast-1</option>
                    <option value="ap-northeast-1">Asia Pacific (Tokyo) - ap-northeast-1</option>
                  </select>
                  {errors.awsRegion && <span className="error-text">{errors.awsRegion}</span>}
                </div>
              </div>
            )}

            {config.provider === 'azure' && (
              <div className="credentials-section">
                <h3 className="credentials-title">🔐 Azure Credentials</h3>
                <p className="credentials-subtitle">These credentials will be securely stored and used only by your agent</p>

                <div className="form-section">
                  <label className="form-label">
                    Azure API Key <span className="required">*</span>
                  </label>
                  <input
                    type="password"
                    className="form-input"
                    placeholder="Your Azure OpenAI API key"
                    value={config.runtimeSecrets.AZURE_API_KEY || ''}
                    onChange={(e) => setConfig({ 
                      ...config, 
                      runtimeSecrets: { ...config.runtimeSecrets, AZURE_API_KEY: e.target.value }
                    })}
                  />
                  {errors.azureApiKey && <span className="error-text">{errors.azureApiKey}</span>}
                </div>

                <div className="form-section">
                  <label className="form-label">
                    Azure API Base URL <span className="required">*</span>
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="https://your-resource.openai.azure.com"
                    value={config.runtimeSecrets.AZURE_API_BASE || ''}
                    onChange={(e) => setConfig({ 
                      ...config, 
                      runtimeSecrets: { ...config.runtimeSecrets, AZURE_API_BASE: e.target.value }
                    })}
                  />
                  {errors.azureApiBase && <span className="error-text">{errors.azureApiBase}</span>}
                  <span className="field-hint">Your Azure OpenAI endpoint (e.g., https://my-resource.openai.azure.com)</span>
                </div>

                <div className="form-section">
                  <label className="form-label">
                    Azure API Version
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="2024-02-15-preview"
                    value={config.runtimeSecrets.AZURE_API_VERSION || '2024-02-15-preview'}
                    onChange={(e) => setConfig({ 
                      ...config, 
                      runtimeSecrets: { ...config.runtimeSecrets, AZURE_API_VERSION: e.target.value }
                    })}
                  />
                  <span className="field-hint">Optional: Azure API version (default: 2024-02-15-preview)</span>
                </div>
              </div>
            )}

            {config.provider === 'openai' && (
              <div className="credentials-section">
                <h3 className="credentials-title">🔐 OpenAI Credentials</h3>
                <p className="credentials-subtitle">These credentials will be securely stored and used only by your agent</p>

                <div className="form-section">
                  <label className="form-label">
                    OpenAI API Key <span className="required">*</span>
                  </label>
                  <input
                    type="password"
                    className="form-input"
                    placeholder="sk-..."
                    value={config.runtimeSecrets.OPENAI_API_KEY || ''}
                    onChange={(e) => setConfig({ 
                      ...config, 
                      runtimeSecrets: { ...config.runtimeSecrets, OPENAI_API_KEY: e.target.value }
                    })}
                  />
                  {errors.openaiApiKey && <span className="error-text">{errors.openaiApiKey}</span>}
                  <span className="field-hint">Your OpenAI API key (starts with sk-)</span>
                </div>
              </div>
            )}

            {config.provider === 'anthropic' && (
              <div className="credentials-section">
                <h3 className="credentials-title">🔐 Anthropic Credentials</h3>
                <p className="credentials-subtitle">These credentials will be securely stored and used only by your agent</p>

                <div className="form-section">
                  <label className="form-label">
                    Anthropic API Key <span className="required">*</span>
                  </label>
                  <input
                    type="password"
                    className="form-input"
                    placeholder="sk-ant-..."
                    value={config.runtimeSecrets.ANTHROPIC_API_KEY || ''}
                    onChange={(e) => setConfig({ 
                      ...config, 
                      runtimeSecrets: { ...config.runtimeSecrets, ANTHROPIC_API_KEY: e.target.value }
                    })}
                  />
                  {errors.anthropicApiKey && <span className="error-text">{errors.anthropicApiKey}</span>}
                  <span className="field-hint">Your Anthropic API key (starts with sk-ant-)</span>
                </div>
              </div>
            )}

            {config.provider === 'vertex-ai' && (
              <div className="credentials-section">
                <h3 className="credentials-title">🔐 Vertex AI Configuration</h3>
                <p className="credentials-subtitle">Vertex AI uses Application Default Credentials (ADC) or service account keys</p>

                <div className="info-box">
                  <p><strong>Note:</strong> Vertex AI authentication typically uses:</p>
                  <ul>
                    <li>Application Default Credentials (ADC) from gcloud CLI</li>
                    <li>Service account JSON key file mounted to the container</li>
                    <li>Workload Identity on GKE</li>
                  </ul>
                  <p>No API key entry is required here. Ensure your deployment environment has proper GCP credentials configured.</p>
                </div>
              </div>
            )}
          </div>
        )}

        {currentStep === 'intelligence' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">STEP 4 — INTELLIGENCE</span>
              <h1 className="step-title">What can it do?</h1>
              <p className="step-subtitle">Specify the capabilities and example prompts to guide users</p>
            </div>

            {config.skills.map((skill, skillIndex) => (
              <div key={skillIndex} className="skill-card">
                <div className="skill-card-header">
                  <h3 className="skill-card-title">Skill {skillIndex + 1}</h3>
                  {config.skills.length > 1 && (
                    <button
                      className="remove-skill-button"
                      onClick={() => removeSkill(skillIndex)}
                      title="Remove skill"
                    >
                      🗑️ Remove
                    </button>
                  )}
                </div>

                <div className="form-section">
                  <label className="form-label">
                    Skill Name <span className="required">*</span>
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="E.g., Research Analysis, Data Processing..."
                    value={skill.name}
                    onChange={(e) => updateSkill(skillIndex, 'name', e.target.value)}
                  />
                  {errors[`skills.${skillIndex}.name`] && <span className="error-text">{errors[`skills.${skillIndex}.name`]}</span>}
                </div>

                <div className="form-section">
                  <label className="form-label">
                    Skill Description <span className="required">*</span>
                  </label>
                  <textarea
                    className="form-textarea"
                    placeholder="Describe what this skill does..."
                    value={skill.description}
                    onChange={(e) => updateSkill(skillIndex, 'description', e.target.value)}
                    rows={3}
                  />
                  {errors[`skills.${skillIndex}.description`] && <span className="error-text">{errors[`skills.${skillIndex}.description`]}</span>}
                </div>

                <div className="form-section">
                  <div className="label-row">
                    <label className="form-label">Prompt Examples</label>
                    <button className="add-button" onClick={() => addExample(skillIndex)}>
                      <span className="add-icon">+</span> Add Example
                    </button>
                  </div>
                  <div className="examples-list">
                    {skill.examples.map((example, exampleIndex) => (
                      <div key={exampleIndex} className="example-item">
                        <input
                          type="text"
                          className="form-input"
                          placeholder={`Example ${exampleIndex + 1}: "What are the latest tech trends?"`}
                          value={example}
                          onChange={(e) => updateExample(skillIndex, exampleIndex, e.target.value)}
                        />
                        {skill.examples.length > 1 && (
                          <button
                            className="remove-button"
                            onClick={() => removeExample(skillIndex, exampleIndex)}
                            title="Remove example"
                          >
                            🗑️
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="form-section">
                  <label className="form-label">Tags (comma-separated)</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder="E.g., research, analysis, data"
                    value={skill.tags.join(', ')}
                    onChange={(e) => updateSkill(skillIndex, 'tags', e.target.value.split(',').map(t => t.trim()).filter(Boolean))}
                  />
                </div>
              </div>
            ))}

            <button className="add-skill-button" onClick={addSkill}>
              <span className="add-icon">+</span> Add Another Skill
            </button>
          </div>
        )}

        {currentStep === 'build' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">STEP 5 — BUILD</span>
              <h1 className="step-title">Build Your Agent</h1>
              <p className="step-subtitle">
                Agent <strong>{config.name}</strong> configured successfully.
                {createdAgentId && <> &middot; ID: <code>{createdAgentId}</code></>}
              </p>
            </div>

            <div className="build-section">
              <h3>Build Your Agent</h3>
              <p>Build a Docker image for your agent to prepare it for deployment.</p>

              <button
                className="btn-primary"
                onClick={handleBuild}
                disabled={buildTriggered}
              >
                {buildTriggered ? '🔨 Building…' : '🔨 Build Agent'}
              </button>

              <div className="build-info">
                <p><strong>What happens next?</strong></p>
                <ul>
                  <li>A Docker image will be built using Minikube's Docker environment</li>
                  <li>The image will contain your agent's code and dependencies</li>
                  <li>Once built, continue to the final step to deploy the agent to Kubernetes</li>
                </ul>
              </div>
            </div>
          </div>
        )}

        {currentStep === 'deploy' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">STEP 6 — DEPLOY</span>
              <h1 className="step-title">Deploy to Kubernetes</h1>
              <p className="step-subtitle">
                {buildComplete
                  ? <>Build complete for <strong>{config.name}</strong>. This is the final step.</>
                  : errors.build
                    ? <>The build for <strong>{config.name}</strong> failed. Go back to retry.</>
                    : <>Building <strong>{config.name}</strong>… Deploy unlocks once the image is ready.</>}
                {createdAgentId && <> &middot; ID: <code>{createdAgentId}</code></>}
              </p>
            </div>

            <div className="build-section">
              <h3>Deploy to Kubernetes</h3>
              <p>Deploy the built image to your Minikube cluster. This is the last step of the agent creation cycle.</p>

              <button
                className="btn-primary"
                onClick={handleDeploy}
                disabled={!buildComplete || deployTriggered}
              >
                {deployTriggered
                  ? '⏳ Deploying…'
                  : buildComplete
                    ? '🚀 Deploy Agent'
                    : '⏳ Waiting for build…'}
              </button>

              {!buildComplete && !errors.build && (
                <span className="disabled-hint">
                  Deploy unlocks once the Docker image finishes building.
                </span>
              )}
              {deployTriggered && (
                <span className="disabled-hint">
                  Deploying to Kubernetes — this panel will close once the agent is running.
                </span>
              )}
              {errors.build && (
                <span className="error-text" style={{ display: 'block', marginTop: '8px' }}>
                  {errors.build}
                </span>
              )}
              {errors.deploy && (
                <span className="error-text" style={{ display: 'block', marginTop: '8px' }}>
                  {errors.deploy}
                </span>
              )}

              <div className="build-info">
                <p><strong>What happens next?</strong></p>
                <ul>
                  <li>The agent image is deployed to the <code>adaptive-agents</code> namespace</li>
                  <li>A Deployment and ClusterIP Service are created for the agent</li>
                  <li>Deployment progress is reported in the chat — you can close this panel once it's running</li>
                </ul>
              </div>
            </div>
          </div>
        )}

        {errors.submit && (
          <div className="error-text" style={{ marginBottom: '1rem' }}>
            {errors.submit}
          </div>
        )}

        {currentStep !== 'build' && currentStep !== 'deploy' && (
          <div className="wizard-actions">
            <div className="wizard-actions-buttons">
              <button
                className="btn-secondary"
                onClick={handlePrevious}
                disabled={currentStep === 'identity'}
              >
                Back
              </button>
              <button
                className="btn-primary"
                onClick={handleNext}
                disabled={isSubmitting}
              >
                {currentStep === 'intelligence'
                  ? (isSubmitting ? 'Creating...' : 'Create Agent')
                  : 'Continue'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default App;
