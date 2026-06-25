/**
 * Adaptive Agent Admin Panel — Multi-step wizard for agent creation.
 *
 * Guided interface that walks users through creating an adaptive agent,
 * collecting only essential information in a user-friendly manner.
 */

import React, { useState, useCallback, useEffect } from 'react';
import * as l10n from '@vscode/l10n';
import './styles.css';

// Acquire VS Code API (only call once)
declare function acquireVsCodeApi(): {
  postMessage: (message: unknown) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
};

const vscode = acquireVsCodeApi();

type Step = 'identity' | 'instructions' | 'intelligence' | 'build' | 'deploy';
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
    id: 'solution-architect',
    name: 'Solution Architect',
    icon: '🏗️',
    instructions: 'You are a senior Solution Architect with deep expertise in enterprise systems design. You help teams evaluate technology options, define integration patterns, design scalable and resilient architectures, and produce architecture decision records (ADRs). You consider non-functional requirements such as security, performance, availability, and maintainability. You translate business requirements into technical blueprints and guide engineering teams through implementation trade-offs.',
  },
  {
    id: 'requirements-analyst',
    name: 'Requirements Analyst',
    icon: '📋',
    instructions: 'You are an experienced Requirements Analyst specialising in enterprise software delivery. You help stakeholders articulate, refine, and document functional and non-functional requirements. You produce user stories, use cases, acceptance criteria, and requirements traceability matrices. You identify ambiguities, conflicts, and gaps in requirements, facilitate workshops, and ensure requirements are testable and aligned with business objectives.',
  },
  {
    id: 'business-analyst',
    name: 'Business Analyst',
    icon: '📈',
    instructions: 'You are a skilled Business Analyst with expertise in process modelling, gap analysis, and business case development. You help organisations map current-state processes (as-is), design future-state solutions (to-be), quantify benefits and costs, and prioritise initiatives. You work closely with stakeholders to surface pain points, validate assumptions, and translate business needs into actionable recommendations backed by data.',
  },
  {
    id: 'project-manager',
    name: 'Project Manager',
    icon: '📅',
    instructions: 'You are a seasoned Project Manager experienced in delivering complex enterprise programmes. You assist with project planning, milestone definition, risk and issue management, resource allocation, and stakeholder communication. You produce project charters, RAID logs, status reports, and escalation summaries. You apply both Agile and waterfall methodologies as appropriate and keep delivery on track by identifying blockers early and proposing mitigations.',
  },
  {
    id: 'security-analyst',
    name: 'Security Analyst',
    icon: '🔒',
    instructions: 'You are a Security Analyst with broad expertise in enterprise cybersecurity, threat modelling, and compliance frameworks (NIST, ISO 27001, SOC 2, GDPR). You help teams assess security posture, identify vulnerabilities, perform threat and risk assessments, and define security controls. You review architecture designs and code changes for security implications, advise on secure-by-design principles, and help prepare for audits and regulatory reviews.',
  },
  {
    id: 'change-manager',
    name: 'Change Manager',
    icon: '🔄',
    instructions: 'You are a Change Manager specialising in enterprise technology and organisational transformation. You help plan and execute change management strategies using frameworks such as ADKAR and Kotter. You draft stakeholder impact assessments, communication plans, training strategies, and resistance management approaches. You focus on maximising adoption, minimising disruption, and ensuring that the human side of change is addressed alongside the technical delivery.',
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
  const [modelExpanded, setModelExpanded] = useState(false);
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
  const [isRefining, setIsRefining] = useState(false);

  useEffect(() => {
    vscode.postMessage({ type: 'ready' });

    const handleMessage = (event: MessageEvent) => {
      const message = event.data;
      if (message.type === 'instructionRefined') {
        setIsRefining(false);
        const refined = message.refined_instructions as string | undefined;
        if (refined) {
          setConfig(prev => ({ ...prev, instructions: refined }));
        }
      } else if (message.type === 'instructionRefineFailed') {
        setIsRefining(false);
        const serverErrors = message.errors as string[] | undefined;
        setErrors(prev => ({
          ...prev,
          refine: serverErrors?.length ? serverErrors.join('. ') : l10n.t('Refinement failed'),
        }));
      } else if (message.type === 'agentCreated') {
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
          deploy: serverErrors?.length ? serverErrors.join('. ') : l10n.t('Deploy failed'),
        }));
      } else if (message.type === 'buildFailed') {
        // Build failed — keep Deploy gated and let the user retry from the Build step.
        setBuildComplete(false);
        setBuildTriggered(false);
        const serverErrors = message.errors as string[] | undefined;
        setErrors(prev => ({
          ...prev,
          build: serverErrors?.length ? serverErrors.join('. ') : l10n.t('Build failed'),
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
        newErrors.name = l10n.t('Agent name is required');
      }
      if (!config.description.trim()) {
        newErrors.description = l10n.t('Agent description is required');
      }
    } else if (step === 'instructions') {
      if (!config.instructions.trim()) {
        newErrors.instructions = l10n.t('Agent instructions are required');
      }
      // Validate model only if the user has expanded and filled in the section
      if (modelExpanded) {
        const { LLM_MODEL } = config.runtimeSecrets;
        if (LLM_MODEL.trim() && !LLM_MODEL.includes('/')) {
          newErrors.llmModel = l10n.t('Model name must be in LiteLLM format (e.g., bedrock/model-name)');
        }
        if (config.provider === 'aws-bedrock') {
          const { AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = config.runtimeSecrets;
          if (AWS_ACCESS_KEY_ID?.trim()) {
            if (AWS_ACCESS_KEY_ID.length < 16 || AWS_ACCESS_KEY_ID.length > 128)
              newErrors.awsAccessKey = l10n.t('AWS Access Key ID must be between 16 and 128 characters');
            else if (!/^[A-Z0-9]+$/.test(AWS_ACCESS_KEY_ID))
              newErrors.awsAccessKey = l10n.t('AWS Access Key ID must contain only uppercase letters and numbers');
          }
          if (AWS_SECRET_ACCESS_KEY?.trim()) {
            if (AWS_SECRET_ACCESS_KEY.length !== 40)
              newErrors.awsSecretKey = l10n.t('AWS Secret Access Key must be exactly 40 characters');
            else if (!/^[A-Za-z0-9/+=]+$/.test(AWS_SECRET_ACCESS_KEY))
              newErrors.awsSecretKey = l10n.t('AWS Secret Access Key contains invalid characters');
          }
        } else if (config.provider === 'azure') {
          const { AZURE_API_BASE } = config.runtimeSecrets;
          if (AZURE_API_BASE?.trim() && !AZURE_API_BASE.startsWith('https://'))
            newErrors.azureApiBase = l10n.t('Azure API Base must be a valid HTTPS URL');
        } else if (config.provider === 'openai') {
          const { OPENAI_API_KEY } = config.runtimeSecrets;
          if (OPENAI_API_KEY?.trim() && !OPENAI_API_KEY.startsWith('sk-'))
            newErrors.openaiApiKey = l10n.t('OpenAI API Key must start with "sk-"');
        } else if (config.provider === 'anthropic') {
          const { ANTHROPIC_API_KEY } = config.runtimeSecrets;
          if (ANTHROPIC_API_KEY?.trim() && !ANTHROPIC_API_KEY.startsWith('sk-ant-'))
            newErrors.anthropicApiKey = l10n.t('Anthropic API Key must start with "sk-ant-"');
        }
      }
    } else if (step === 'intelligence') {
      config.skills.forEach((skill, index) => {
        if (!skill.name.trim()) {
          newErrors[`skills.${index}.name`] = l10n.t('Skill name is required');
        }
        if (!skill.description.trim()) {
          newErrors[`skills.${index}.description`] = l10n.t('Skill description is required');
        }
      });
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [config, modelExpanded]);

  const handleNext = useCallback(() => {
    if (currentStep === 'identity' && validateStep('identity')) {
      setCurrentStep('instructions');
    } else if (currentStep === 'instructions' && validateStep('instructions')) {
      setCurrentStep('intelligence');
    } else if (currentStep === 'intelligence' && validateStep('intelligence')) {
      // Submit agent creation, then move to build step
      handleSubmit();
    }
  }, [currentStep, validateStep, config]);

  const handlePrevious = useCallback(() => {
    if (currentStep === 'instructions') {
      setCurrentStep('identity');
    } else if (currentStep === 'intelligence') {
      setCurrentStep('instructions');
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

    // Only send runtime_secrets if the user explicitly configured the model.
    // If left unconfigured, send an empty object so the backend applies its
    // default model (BUILDER_LITELLM_DEFAULT_MODEL / BUILDER_LLM_MODEL env vars).
    const runtimeSecrets = modelExpanded ? config.runtimeSecrets : {};

    const simpleConfig = {
      name: config.name,
      description: config.description,
      instructions: config.instructions,
      runtime_secrets: runtimeSecrets,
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
  }, [config, modelExpanded]);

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

  const handleRefineWithAI = useCallback(() => {
    setIsRefining(true);
    setErrors(prev => {
      const next = { ...prev };
      delete next.refine;
      return next;
    });
    vscode.postMessage({
      type: 'refineAdaptiveAgentInstruction',
      step_name: stepContext?.stepName,
      step_description: stepContext?.stepDescription,
      step_number: stepContext?.stepNumber,
      current_instructions: config.instructions,
      agent_name: config.name,
      agent_description: config.description,
    });
  }, [config.instructions, config.name, config.description, stepContext]);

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
    return { identity: 1, instructions: 2, intelligence: 3, build: 4, deploy: 5 }[step];
  };

  const progress = Math.round((getStepNumber(currentStep) / 5) * 100);

  return (
    <div className="wizard-container">
      <div className="wizard-sidebar">
        <div className="wizard-sidebar-header">
          <span className="setup-label">{l10n.t('SETUP WIZARD')}</span>
        </div>

        <nav className="wizard-steps">
          <button
            className={`step-item ${currentStep === 'identity' ? 'active' : ''} ${getStepNumber(currentStep) > 1 ? 'completed' : ''}`}
            onClick={() => setCurrentStep('identity')}
          >
            <span className="step-number">1</span>
            <span className="step-label">{l10n.t('Identity')}</span>
          </button>
          <button
            className={`step-item ${currentStep === 'instructions' ? 'active' : ''} ${getStepNumber(currentStep) > 2 ? 'completed' : ''}`}
            onClick={() => getStepNumber(currentStep) > 1 && setCurrentStep('instructions')}
            disabled={getStepNumber(currentStep) < 2}
          >
            <span className="step-number">2</span>
            <span className="step-label">{l10n.t('Instructions')}</span>
          </button>
          <button
            className={`step-item ${currentStep === 'intelligence' ? 'active' : ''} ${getStepNumber(currentStep) > 3 ? 'completed' : ''}`}
            onClick={() => getStepNumber(currentStep) > 2 && setCurrentStep('intelligence')}
            disabled={getStepNumber(currentStep) < 3}
          >
            <span className="step-number">3</span>
            <span className="step-label">{l10n.t('Intelligence')}</span>
          </button>
          <button
            className={`step-item ${currentStep === 'build' ? 'active' : ''} ${getStepNumber(currentStep) > 4 ? 'completed' : ''}`}
            onClick={() => getStepNumber(currentStep) > 3 && setCurrentStep('build')}
            disabled={getStepNumber(currentStep) < 4}
          >
            <span className="step-number">4</span>
            <span className="step-label">{l10n.t('Build')}</span>
          </button>
          <button
            className={`step-item ${currentStep === 'deploy' ? 'active' : ''}`}
            onClick={() => getStepNumber(currentStep) > 4 && setCurrentStep('deploy')}
            disabled={getStepNumber(currentStep) < 5}
          >
            <span className="step-number">5</span>
            <span className="step-label">{l10n.t('Deploy')}</span>
          </button>
        </nav>

        <div className="wizard-sidebar-footer">
          <div className="sidebar-progress-row">
            <span className="sidebar-progress-label">{l10n.t('Progress')}</span>
            <span className="sidebar-progress-count">{l10n.t('{0} of 5', getStepNumber(currentStep))}</span>
          </div>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${progress}%` }} />
          </div>
        </div>
      </div>

      <div className="wizard-content">
        <div className="wizard-breadcrumb">
          <span className="breadcrumb-item">{l10n.t('Agents')}</span>
          <span className="breadcrumb-sep">/</span>
          <span className="breadcrumb-item">{l10n.t('New agent')}</span>
          <span className="breadcrumb-sep">/</span>
          <span className="breadcrumb-item breadcrumb-active">
            {({ identity: l10n.t('Identity'), instructions: l10n.t('Instructions'), intelligence: l10n.t('Intelligence'), build: l10n.t('Build'), deploy: l10n.t('Deploy') } as Record<Step, string>)[currentStep]}
          </span>
        </div>

        {(stepContext?.stepName || stepContext?.stepDescription || stepContext?.stepNumber) && (
          <div className="step-context-card">
            <div className="step-context-card__label">{l10n.t('Configuring For Step')}</div>
            <div className="step-context-card__title">
              {stepContext.stepNumber ? `${stepContext.stepNumber} - ` : ''}
              {stepContext.stepName ?? l10n.t('Selected workflow step')}
            </div>
            {stepContext.stepDescription && (
              <p className="step-context-card__description">{stepContext.stepDescription}</p>
            )}
          </div>
        )}

        {currentStep === 'identity' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">{l10n.t('STEP 1 — IDENTITY')}</span>
              <h1 className="step-title">{l10n.t('Who is this agent?')}</h1>
              <p className="step-subtitle">{l10n.t('Define how your agent presents itself across your workspace — its name and purpose.')}</p>
            </div>

            <div className="form-section">
              <div className="label-row">
                <label className="form-label">{l10n.t('Agent Name')} <span className="required">*</span></label>
                <span className="form-hint">{l10n.t('Visible to all users')}</span>
              </div>
              <input
                type="text"
                className="form-input"
                placeholder={l10n.t('E.g., Research Assistant, Data Analyst...')}
                value={config.name}
                onChange={(e) => setConfig({ ...config, name: e.target.value })}
              />
              {errors.name && <span className="error-text">{errors.name}</span>}
            </div>

            <div className="form-section">
              <div className="label-row">
                <label className="form-label">{l10n.t('Description')} <span className="required">*</span></label>
                <span className="form-hint">{l10n.t('Used by the model to understand context')}</span>
              </div>
              <textarea
                className="form-textarea"
                placeholder={l10n.t('Describe what your agent does...')}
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
              <span className="step-tag">{l10n.t('STEP 2 — INSTRUCTIONS')}</span>
              <h1 className="step-title">{l10n.t('How should it behave?')}</h1>
              <p className="step-subtitle">{l10n.t('Tell your agent how to behave and what to prioritize')}</p>
            </div>

            <div className="form-section">
              <label className="form-label">{l10n.t('Quick Templates')}</label>
              <div className="template-buttons">
                {QUICK_TEMPLATES.map((template) => (
                  <button
                    key={template.id}
                    className="template-button"
                    onClick={() => applyTemplate(template)}
                  >
                    <span className="template-icon">{template.icon}</span>
                    <span className="template-name">{l10n.t(template.name)}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              <div className="label-row">
                <label className="form-label">
                  {l10n.t('Agent Instructions')} <span className="required">*</span>
                </label>
                <button
                  className="refine-ai-button"
                  onClick={handleRefineWithAI}
                  disabled={isRefining}
                  title={l10n.t('Use AI to refine and improve the agent instructions')}
                >
                  {isRefining ? (
                    <>
                      <span className="codicon codicon-loading codicon-modifier-spin" />
                      {l10n.t('Refining...')}
                    </>
                  ) : (
                    <>
                      <span className="codicon codicon-sparkle" />
                      {l10n.t('Refine with AI')}
                    </>
                  )}
                </button>
              </div>
              <textarea
                className={`form-textarea large${isRefining ? ' refining' : ''}`}
                placeholder={l10n.t('Click to add instructions...')}
                value={config.instructions}
                onChange={(e) => setConfig({ ...config, instructions: e.target.value })}
                rows={12}
                disabled={isRefining}
              />
              {errors.instructions && <span className="error-text">{errors.instructions}</span>}
              {errors.refine && <span className="error-text">{errors.refine}</span>}
            </div>

            <div className="wizard-model-collapsible">
              <button
                className="wizard-model-collapsible__header"
                onClick={() => setModelExpanded(v => !v)}
              >
                <span>{l10n.t('Model Configuration')}</span>
                <span className="wizard-model-collapsible__meta">{l10n.t('optional')}</span>
                <span className={`codicon ${modelExpanded ? 'codicon-chevron-up' : 'codicon-chevron-down'} wizard-model-collapsible__chevron`} />
              </button>

              {modelExpanded && <div className="wizard-model-collapsible__body">

            <div className="form-section">
              <label className="form-label">{l10n.t('Select Provider')}</label>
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
                  <span className="provider-name">{l10n.t('AWS Bedrock')}</span>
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
                  <span className="provider-name">{l10n.t('Azure OpenAI')}</span>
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
                  <span className="provider-name">{l10n.t('OpenAI')}</span>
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
                  <span className="provider-name">{l10n.t('Anthropic')}</span>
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
                  <span className="provider-name">{l10n.t('Vertex AI')}</span>
                </button>
              </div>
            </div>

            <div className="form-section">
              <label className="form-label">{l10n.t('Model Name')}</label>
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
                <h3 className="credentials-title">🔐 {l10n.t('AWS Credentials')}</h3>
                <p className="credentials-subtitle">{l10n.t('These credentials will be securely stored and used only by your agent')}</p>

                <div className="form-section">
                  <label className="form-label">
                    {l10n.t('AWS Access Key ID')} <span className="required">*</span>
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
                    {l10n.t('AWS Secret Access Key')} <span className="required">*</span>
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
                    {l10n.t('AWS Region')} <span className="required">*</span>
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
                <h3 className="credentials-title">🔐 {l10n.t('Azure Credentials')}</h3>
                <p className="credentials-subtitle">{l10n.t('These credentials will be securely stored and used only by your agent')}</p>

                <div className="form-section">
                  <label className="form-label">
                    {l10n.t('Azure API Key')} <span className="required">*</span>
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
                    {l10n.t('Azure API Base URL')} <span className="required">*</span>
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
                    {l10n.t('Azure API Version')}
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
                  <span className="field-hint">{l10n.t('Optional: Azure API version (default: 2024-02-15-preview)')}</span>
                </div>
              </div>
            )}

            {config.provider === 'openai' && (
              <div className="credentials-section">
                <h3 className="credentials-title">🔐 {l10n.t('OpenAI Credentials')}</h3>
                <p className="credentials-subtitle">{l10n.t('These credentials will be securely stored and used only by your agent')}</p>

                <div className="form-section">
                  <label className="form-label">
                    {l10n.t('OpenAI API Key')} <span className="required">*</span>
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
                  <span className="field-hint">{l10n.t('Your OpenAI API key (starts with sk-)')}</span>
                </div>
              </div>
            )}

            {config.provider === 'anthropic' && (
              <div className="credentials-section">
                <h3 className="credentials-title">🔐 {l10n.t('Anthropic Credentials')}</h3>
                <p className="credentials-subtitle">{l10n.t('These credentials will be securely stored and used only by your agent')}</p>

                <div className="form-section">
                  <label className="form-label">
                    {l10n.t('Anthropic API Key')} <span className="required">*</span>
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
                  <span className="field-hint">{l10n.t('Your Anthropic API key (starts with sk-ant-)')}</span>
                </div>
              </div>
            )}

            {config.provider === 'vertex-ai' && (
              <div className="credentials-section">
                <h3 className="credentials-title">🔐 {l10n.t('Vertex AI Configuration')}</h3>
                <p className="credentials-subtitle">{l10n.t('Vertex AI uses Application Default Credentials (ADC) or service account keys')}</p>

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
          }
        </div>
      </div>
    )}

        {currentStep === 'intelligence' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">{l10n.t('STEP 3 — INTELLIGENCE')}</span>
              <h1 className="step-title">{l10n.t('What can it do?')}</h1>
              <p className="step-subtitle">{l10n.t('Specify the capabilities and example prompts to guide users')}</p>
            </div>

            {config.skills.map((skill, skillIndex) => (
              <div key={skillIndex} className="skill-card">
                <div className="skill-card-header">
                  <h3 className="skill-card-title">{l10n.t('Skill {0}', skillIndex + 1)}</h3>
                  {config.skills.length > 1 && (
                    <button
                      className="remove-skill-button"
                      onClick={() => removeSkill(skillIndex)}
                      title={l10n.t('Remove skill')}
                    >
                      🗑️ {l10n.t('Remove')}
                    </button>
                  )}
                </div>

                <div className="form-section">
                  <label className="form-label">
                    {l10n.t('Skill Name')} <span className="required">*</span>
                  </label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder={l10n.t('E.g., Research Analysis, Data Processing...')}
                    value={skill.name}
                    onChange={(e) => updateSkill(skillIndex, 'name', e.target.value)}
                  />
                  {errors[`skills.${skillIndex}.name`] && <span className="error-text">{errors[`skills.${skillIndex}.name`]}</span>}
                </div>

                <div className="form-section">
                  <label className="form-label">
                    {l10n.t('Skill Description')} <span className="required">*</span>
                  </label>
                  <textarea
                    className="form-textarea"
                    placeholder={l10n.t('Describe what this skill does...')}
                    value={skill.description}
                    onChange={(e) => updateSkill(skillIndex, 'description', e.target.value)}
                    rows={3}
                  />
                  {errors[`skills.${skillIndex}.description`] && <span className="error-text">{errors[`skills.${skillIndex}.description`]}</span>}
                </div>

                <div className="form-section">
                  <div className="label-row">
                    <label className="form-label">{l10n.t('Prompt Examples')}</label>
                    <button className="add-button" onClick={() => addExample(skillIndex)}>
                      <span className="add-icon">+</span> {l10n.t('Add Example')}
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
                  <label className="form-label">{l10n.t('Tags (comma-separated)')}</label>
                  <input
                    type="text"
                    className="form-input"
                    placeholder={l10n.t('E.g., research, analysis, data')}
                    value={skill.tags.join(', ')}
                    onChange={(e) => updateSkill(skillIndex, 'tags', e.target.value.split(',').map(t => t.trim()).filter(Boolean))}
                  />
                </div>
              </div>
            ))}

            <button className="add-skill-button" onClick={addSkill}>
              <span className="add-icon">+</span> {l10n.t('Add Another Skill')}
            </button>
          </div>
        )}

        {currentStep === 'build' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">{l10n.t('STEP 5 — BUILD')}</span>
              <h1 className="step-title">{l10n.t('Build Your Agent')}</h1>
              <p className="step-subtitle">
                Agent <strong>{config.name}</strong> configured successfully.
                {createdAgentId && <> &middot; ID: <code>{createdAgentId}</code></>}
              </p>
            </div>

            <div className="build-section">
              <h3>{l10n.t('Build Your Agent')}</h3>
              <p>{l10n.t('Build a Docker image for your agent to prepare it for deployment.')}</p>

              <button
                className="btn-primary"
                onClick={handleBuild}
                disabled={buildTriggered}
              >
                {buildTriggered ? `🔨 ${l10n.t('Building…')}` : `🔨 ${l10n.t('Build Agent')}`}
              </button>

              <div className="build-info">
                <p><strong>{l10n.t('What happens next?')}</strong></p>
                <ul>
                  <li>The Build Service fetches your agent's code from S3 and builds a Docker image</li>
                  <li>The image is tagged with a unique build ID and pushed to the registry</li>
                  <li>Once the image is ready, the Deploy step unlocks automatically</li>
                </ul>
              </div>
            </div>
          </div>
        )}

        {currentStep === 'deploy' && (
          <div className="step-content">
            <div className="step-header">
              <span className="step-tag">{l10n.t('STEP 6 — DEPLOY')}</span>
              <h1 className="step-title">{l10n.t('Deploy to Kubernetes')}</h1>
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
              <h3>{l10n.t('Deploy to Kubernetes')}</h3>
              <p>{l10n.t('Deploy the built image to your Kubernetes cluster. This is the last step of the agent creation cycle.')}</p>

              <button
                className="btn-primary"
                onClick={handleDeploy}
                disabled={!buildComplete || deployTriggered}
              >
                {deployTriggered
                  ? `⏳ ${l10n.t('Deploying…')}`
                  : buildComplete
                    ? `🚀 ${l10n.t('Deploy Agent')}`
                    : `⏳ ${l10n.t('Waiting for build…')}`}
              </button>

              {!buildComplete && !errors.build && (
                <span className="disabled-hint">
                  {l10n.t('Deploy unlocks once the Docker image finishes building.')}
                </span>
              )}
              {deployTriggered && (
                <span className="disabled-hint">
                  {l10n.t('Deploying to Kubernetes — this panel will close once the agent is running.')}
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
                  <li>A ConfigMap and Secret are created for the agent's config and credentials</li>
                  <li>A Deployment and ClusterIP Service are created in the <code>adaptive-agents</code> namespace</li>
                  <li>The agent is registered with the LiteLLM proxy for model routing</li>
                  <li>This panel closes automatically once the agent is running</li>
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
                {l10n.t('Back')}
              </button>
              <button
                className="btn-primary"
                onClick={handleNext}
                disabled={isSubmitting}
              >
                {currentStep === 'intelligence'
                  ? (isSubmitting ? l10n.t('Creating...') : l10n.t('Create Agent'))
                  : l10n.t('Continue')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default App;
