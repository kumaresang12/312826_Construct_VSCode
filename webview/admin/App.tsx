/**
 * Adaptive Agent Admin Panel — Dynamic form that loads template from JSON.
 *
 * Dynamically generates form fields based on template structure,
 * validates all required fields, and submits configuration to backend.
 */

import React, { useState, useEffect, useCallback } from 'react';
import './styles.css';

// Acquire VS Code API (only call once)
declare function acquireVsCodeApi(): {
  postMessage: (message: unknown) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
};

const vscode = acquireVsCodeApi();

type FieldValue = 
  | string 
  | number 
  | boolean 
  | null 
  | Array<string | number | boolean | null | Record<string, any>>
  | Record<string, any>;

interface AdminAppProps {
  nodeId?: string;
  nodeData?: Record<string, unknown>;
  template?: Record<string, FieldValue>;
}

const App: React.FC<AdminAppProps> = () => {
  const [nodeId, setNodeId] = useState<string>('');
  const [config, setConfig] = useState<Record<string, FieldValue>>({});
  const [template, setTemplate] = useState<Record<string, FieldValue> | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = event.data;
      console.log('[AdminWebview] Received message:', message.type);
      
      if (message.type === 'init') {
        console.log('[AdminWebview] Init message received');
        setNodeId(message.nodeId || '');
        
        // Load template
        if (message.template) {
          console.log('[AdminWebview] Template loaded');
          setTemplate(message.template as Record<string, FieldValue>);
          
          // Initialize config with template defaults or from nodeData
          const nodeData = message.nodeData as Record<string, unknown>;
          const agentMapping = nodeData?.agentMapping as Record<string, unknown> | undefined;
          const existingConfig = agentMapping?.config as Record<string, FieldValue> | undefined;
          
          if (existingConfig) {
            console.log('[AdminWebview] Pre-populating from existing config');
            setConfig(existingConfig);
          } else {
            console.log('[AdminWebview] Initializing with template defaults');
            setConfig(JSON.parse(JSON.stringify(message.template)));
          }
        }
      }
    };

    window.addEventListener('message', handleMessage);
    vscode.postMessage({ type: 'ready' });

    return () => window.removeEventListener('message', handleMessage);
  }, []);

  // Validate that all required fields are filled
  const validateConfig = useCallback((cfg: Record<string, FieldValue>): Record<string, string> => {
    const errs: Record<string, string> = {};
    
    const validateRecursive = (obj: Record<string, FieldValue>, path: string = '') => {
      for (const key in obj) {
        const value = obj[key];
        const fieldPath = path ? `${path}.${key}` : key;
        
        if (value === null || value === undefined || value === '') {
          errs[fieldPath] = 'This field is required';
        } else if (Array.isArray(value)) {
          if (value.length === 0) {
            // Arrays can be empty - no error
          } else {
            // Validate array items if they are objects
            value.forEach((item, idx) => {
              if (item && typeof item === 'object' && !Array.isArray(item)) {
                validateRecursive(item as Record<string, FieldValue>, `${fieldPath}[${idx}]`);
              }
            });
          }
        } else if (typeof value === 'object') {
          validateRecursive(value as Record<string, FieldValue>, fieldPath);
        }
      }
    };
    
    validateRecursive(cfg);
    return errs;
  }, []);

  // Update nested field value
  const updateField = useCallback((path: string, value: FieldValue) => {
    setConfig(prev => {
      const newConfig = JSON.parse(JSON.stringify(prev));
      const keys = path.split('.');
      let current: any = newConfig;
      
      for (let i = 0; i < keys.length - 1; i++) {
        const key = keys[i];
        const arrayMatch = key.match(/^(.+)\[(\d+)\]$/);
        
        if (arrayMatch) {
          const arrKey = arrayMatch[1];
          const arrIdx = parseInt(arrayMatch[2], 10);
          current = current[arrKey][arrIdx];
        } else {
          if (!current[key]) {
            current[key] = {};
          }
          current = current[key];
        }
      }
      
      const lastKey = keys[keys.length - 1];
      const arrayMatch = lastKey.match(/^(.+)\[(\d+)\]$/);
      
      if (arrayMatch) {
        const arrKey = arrayMatch[1];
        const arrIdx = parseInt(arrayMatch[2], 10);
        current[arrKey][arrIdx] = value;
      } else {
        current[lastKey] = value;
      }
      
      return newConfig;
    });
  }, []);

  // Add item to array field
  const addArrayItem = useCallback((path: string, defaultValue: FieldValue) => {
    setConfig(prev => {
      const newConfig = JSON.parse(JSON.stringify(prev));
      const keys = path.split('.');
      let current: any = newConfig;
      
      for (let i = 0; i < keys.length - 1; i++) {
        current = current[keys[i]];
      }
      
      const lastKey = keys[keys.length - 1];
      if (!Array.isArray(current[lastKey])) {
        current[lastKey] = [];
      }
      current[lastKey].push(defaultValue);
      
      return newConfig;
    });
  }, []);

  // Remove item from array field
  const removeArrayItem = useCallback((path: string, index: number) => {
    setConfig(prev => {
      const newConfig = JSON.parse(JSON.stringify(prev));
      const keys = path.split('.');
      let current: any = newConfig;
      
      for (let i = 0; i < keys.length - 1; i++) {
        current = current[keys[i]];
      }
      
      const lastKey = keys[keys.length - 1];
      if (Array.isArray(current[lastKey])) {
        current[lastKey].splice(index, 1);
      }
      
      return newConfig;
    });
  }, []);

  // Get value from nested path
  const getValue = (obj: Record<string, FieldValue>, path: string): FieldValue => {
    const keys = path.split('.');
    let current: any = obj;
    
    for (const key of keys) {
      const arrayMatch = key.match(/^(.+)\[(\d+)\]$/);
      if (arrayMatch) {
        const arrKey = arrayMatch[1];
        const arrIdx = parseInt(arrayMatch[2], 10);
        current = current?.[arrKey]?.[arrIdx];
      } else {
        current = current?.[key];
      }
      
      if (current === undefined) return '';
    }
    
    return current;
  };

  const handleSubmit = useCallback(() => {
    console.log('[AdminWebview] Submit clicked');
    const validationErrors = validateConfig(config);
    setErrors(validationErrors);

    if (Object.keys(validationErrors).length === 0) {
      console.log('[AdminWebview] Validation passed, submitting config');
      vscode.postMessage({
        type: 'submitAdaptiveAgentConfig',
        nodeId,
        config,
      });
    } else {
      console.log('[AdminWebview] Validation failed:', validationErrors);
    }
  }, [nodeId, config, validateConfig]);

  const isFormValid = Object.keys(errors).length === 0 && template !== null;

  // Render input field based on type
  const renderField = (
    fieldPath: string,
    fieldValue: FieldValue,
    fieldName: string
  ): React.ReactElement => {
    const value = getValue(config, fieldPath);
    const error = errors[fieldPath];

    // Handle arrays
    if (Array.isArray(fieldValue)) {
      const arrayValue = value as FieldValue[] || [];
      const itemTemplate = fieldValue[0];
      const isObjectArray = itemTemplate && typeof itemTemplate === 'object' && !Array.isArray(itemTemplate);
      
      return (
        <div key={fieldPath} className="form-section">
          <label className="form-label">{fieldName}</label>
          {arrayValue.map((item, idx) => (
            <div key={idx} className="array-item">
              {isObjectArray ? (
                <div className="nested-object">
                  {Object.entries(itemTemplate as Record<string, FieldValue>).map(([subKey, subValue]) => (
                    renderField(`${fieldPath}[${idx}].${subKey}`, subValue, subKey)
                  ))}
                </div>
              ) : (
                <input
                  type="text"
                  className="form-input"
                  value={String(item)}
                  onChange={(e) => updateField(`${fieldPath}[${idx}]`, e.target.value)}
                />
              )}
              <button
                type="button"
                className="btn-secondary"
                onClick={() => removeArrayItem(fieldPath, idx)}
              >
                Remove
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => addArrayItem(fieldPath, isObjectArray ? JSON.parse(JSON.stringify(itemTemplate)) : '')}
          >
            Add {fieldName}
          </button>
          {error && <span className="error-text">{error}</span>}
        </div>
      );
    }

    // Handle nested objects
    if (fieldValue && typeof fieldValue === 'object' && !Array.isArray(fieldValue)) {
      return (
        <div key={fieldPath} className="form-section">
          <h3 className="section-title">{fieldName}</h3>
          {Object.entries(fieldValue as Record<string, FieldValue>).map(([subKey, subValue]) => (
            renderField(`${fieldPath}.${subKey}`, subValue, subKey)
          ))}
        </div>
      );
    }

    // Handle primitive types
    const inputType = typeof fieldValue === 'number' ? 'number' : 
                     typeof fieldValue === 'boolean' ? 'checkbox' : 'text';
    
    if (fieldName === 'system_prompt' || fieldName === 'description') {
      return (
        <div key={fieldPath} className="form-group">
          <label htmlFor={fieldPath} className="form-label">{fieldName}</label>
          <textarea
            id={fieldPath}
            className="form-textarea"
            value={String(value || '')}
            onChange={(e) => updateField(fieldPath, e.target.value)}
            rows={4}
          />
          {error && <span className="error-text">{error}</span>}
        </div>
      );
    }

    if (inputType === 'checkbox') {
      return (
        <div key={fieldPath} className="form-group">
          <label htmlFor={fieldPath} className="form-label checkbox-label">
            <input
              type="checkbox"
              id={fieldPath}
              checked={Boolean(value)}
              onChange={(e) => updateField(fieldPath, e.target.checked)}
            />
            {fieldName}
          </label>
          {error && <span className="error-text">{error}</span>}
        </div>
      );
    }

    return (
      <div key={fieldPath} className="form-group">
        <label htmlFor={fieldPath} className="form-label">{fieldName}</label>
        <input
          type={inputType}
          id={fieldPath}
          className="form-input"
          value={inputType === 'number' ? Number(value) : String(value || '')}
          onChange={(e) => updateField(fieldPath, inputType === 'number' ? Number(e.target.value) : e.target.value)}
        />
        {error && <span className="error-text">{error}</span>}
      </div>
    );
  };

  if (!template) {
    return (
      <div className="container">
        <div className="header">
          <h1>Loading...</h1>
        </div>
      </div>
    );
  }

  return (
    <div className="container">
      <div className="header">
        <h1>Configure Adaptive Agent</h1>
        <p className="subtitle">Fill in all required fields to configure your custom agent</p>
      </div>

      <form className="form" onSubmit={(e) => { e.preventDefault(); handleSubmit(); }}>
        {Object.entries(template).map(([key, value]) => (
          renderField(key, value, key)
        ))}

        <div className="form-actions">
          <button
            type="submit"
            className="btn-primary"
            disabled={!isFormValid}
          >
            Submit Configuration
          </button>
        </div>
      </form>
    </div>
  );
};

export default App;
