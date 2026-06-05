/**
 * Adaptive Agent Admin Panel — Multi-step wizard for agent creation.
 *
 * Guided interface that walks users through creating an adaptive agent,
 * collecting only essential information in a user-friendly manner.
 */

import React, { useState, useCallback } from 'react';
import './styles.css';

// Acquire VS Code API (only call once)
declare function acquireVsCodeApi(): {
  postMessage: (message: unknown) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
};

const vscode = acquireVsCodeApi();

type Step = 'identity' | 'instructions' | 'model' | 'intelligence';

interface AgentConfig {
  name: string;
  description: string;
  icon: string;
  instructions: string;
  runtimeSecrets: {
    LLM_MODEL: string;
    AWS_ACCESS_KEY_ID: string;
    AWS_SECRET_ACCESS_KEY: string;
    AWS_REGION_NAME: string;
  };
  skills: Array<{
    name: string;
    description: string;
    tags: string[];
    examples: string[];
  }>;
}

const DEFAULT_ICONS = ['🤖', '💬', '⚡', '📊', '⭐', '🎯', '🔍', '🛠️'];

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
  const [config, setConfig] = useState<AgentConfig>({
    name: '',
    description: '',
    icon: '🤖',
    instructions: '',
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
      if (!config.runtimeSecrets.LLM_MODEL.trim()) {
        newErrors.llmModel = 'Model name is required';
      }
      if (!config.runtimeSecrets.AWS_ACCESS_KEY_ID.trim()) {
        newErrors.awsAccessKey = 'AWS Access Key ID is required';
      }
      if (!config.runtimeSecrets.AWS_SECRET_ACCESS_KEY.trim()) {
        newErrors.awsSecretKey = 'AWS Secret Access Key is required';
      }
      if (!config.runtimeSecrets.AWS_REGION_NAME.trim()) {
        newErrors.awsRegion = 'AWS Region is required';
      }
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
      // Submit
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
    }
  }, [currentStep]);

  const handleSubmit = useCallback(() => {
    console.log('[AdminWebview] Submitting config:', config);
    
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

  const applyTemplate = useCallback((template: typeof QUICK_TEMPLATES[0]) => {
    setConfig(prev => ({
      ...prev,
      instructions: template.instructions,
      icon: template.icon,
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
    return { identity: 1, instructions: 2, model: 3, intelligence: 4 }[step];
  };

  const progress = Math.round((getStepNumber(currentStep) / 4) * 100);

  return (
    <div className="wizard-container">
      <div className="wizard-sidebar">
        <div className="wizard-header">
          <h2 className="wizard-title">Create Agent</h2>
          <div className="wizard-progress">
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${progress}%` }} />
            </div>
            <span className="progress-text">{progress}% complete</span>
          </div>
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
            className={`step-item ${currentStep === 'intelligence' ? 'active' : ''}`}
            onClick={() => getStepNumber(currentStep) > 3 && setCurrentStep('intelligence')}
            disabled={getStepNumber(currentStep) < 4}
          >
            <span className="step-number">4</span>
            <span className="step-label">Intelligence</span>
          </button>
        </nav>
      </div>

      <div className="wizard-content">
        {currentStep === 'identity' && (
          <div className="step-content">
            <div className="step-header">
              <h1 className="step-title">Create Your Agent Identity</h1>
              <p className="step-subtitle">Start with the basics - what to call this agent and how to identify it across your workspace</p>
            </div>

            <div className="form-section">
              <label className="form-label">
                Agent Name <span className="required">*</span>
              </label>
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
              <label className="form-label">
                Agent Description <span className="required">*</span>
              </label>
              <textarea
                className="form-textarea"
                placeholder="Describe what your agent does..."
                value={config.description}
                onChange={(e) => setConfig({ ...config, description: e.target.value })}
                rows={4}
              />
              {errors.description && <span className="error-text">{errors.description}</span>}
            </div>

            <div className="form-section">
              <label className="form-label">Select Agent Icon</label>
              <div className="icon-grid">
                {DEFAULT_ICONS.map((icon) => (
                  <button
                    key={icon}
                    className={`icon-button ${config.icon === icon ? 'selected' : ''}`}
                    onClick={() => setConfig({ ...config, icon })}
                  >
                    {icon}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {currentStep === 'instructions' && (
          <div className="step-content">
            <div className="step-header">
              <h1 className="step-title">Define Agent Instructions</h1>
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
              <h1 className="step-title">Configure AI Model</h1>
              <p className="step-subtitle">Provide the model and credentials for your agent's AI capabilities</p>
            </div>

            <div className="form-section">
              <label className="form-label">
                Provider
              </label>
              <div className="provider-badge">
                <span className="provider-icon">☁️</span>
                <span className="provider-name">AWS Bedrock</span>
                <span className="provider-note">(More providers coming soon)</span>
              </div>
            </div>

            <div className="form-section">
              <label className="form-label">
                Model Name <span className="required">*</span>
              </label>
              <input
                type="text"
                className="form-input"
                placeholder="bedrock/anthropic.claude-3-sonnet-20240229-v1:0"
                value={config.runtimeSecrets.LLM_MODEL}
                onChange={(e) => setConfig({ 
                  ...config, 
                  runtimeSecrets: { ...config.runtimeSecrets, LLM_MODEL: e.target.value }
                })}
              />
              {errors.llmModel && <span className="error-text">{errors.llmModel}</span>}
              <span className="field-hint">LiteLLM model identifier (e.g., bedrock/anthropic.claude-3-sonnet-20240229-v1:0)</span>
            </div>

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
                  value={config.runtimeSecrets.AWS_ACCESS_KEY_ID}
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
                  value={config.runtimeSecrets.AWS_SECRET_ACCESS_KEY}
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
                  value={config.runtimeSecrets.AWS_REGION_NAME}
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
          </div>
        )}

        {currentStep === 'intelligence' && (
          <div className="step-content">
            <div className="step-header">
              <h1 className="step-title">Define Agent Skills</h1>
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

        <div className="wizard-actions">
          <button
            className="btn-secondary"
            onClick={handlePrevious}
            disabled={currentStep === 'identity'}
          >
            Previous
          </button>
          <button
            className="btn-primary"
            onClick={handleNext}
          >
            {currentStep === 'intelligence' ? 'Create Agent' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default App;
