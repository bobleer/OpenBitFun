//! Per-turn output contracts, checked before successful settlement.
use anyhow::Result;
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// Structured-output failures can be downcast from the error in `TurnOutcome::Failed`.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum StructuredOutputError {
    #[error("invalid output schema: {0}")]
    InvalidSchema(String),
    #[error("model provider does not support structured output with tools")]
    UnsupportedProvider,
    #[error("the requested output schema does not match the interrupted turn")]
    RecoveryMismatch,
    #[error("structured output stream was incomplete: {0}")]
    Incomplete(String),
    #[error("model output is not JSON: {0}")]
    InvalidJson(#[source] serde_json::Error),
    #[error("model output violates the schema at {instance_path} (schema {schema_path})")]
    SchemaMismatch {
        instance_path: String,
        schema_path: String,
    },
    #[error("could not deserialize validated model output: {0}")]
    Decode(#[source] serde_json::Error),
}

pub(crate) struct OutputContract<T> {
    pub(crate) schema: Option<Value>,
    pub(crate) finish: Box<dyn FnOnce(String) -> Result<T> + Send>,
}

impl OutputContract<String> {
    pub(crate) fn text() -> Result<Self> {
        Ok(Self {
            schema: None,
            finish: Box::new(Ok),
        })
    }
}

impl<T: JsonSchema + DeserializeOwned> OutputContract<T> {
    pub(crate) fn typed() -> Result<Self> {
        let schema = schemars::schema_for!(T).to_value();
        let validator = jsonschema::options()
            .offline()
            .build(&schema)
            .map_err(|error| StructuredOutputError::InvalidSchema(error.to_string()))?;
        Ok(Self {
            schema: Some(schema),
            finish: Box::new(move |text| {
                let value: Value =
                    serde_json::from_str(&text).map_err(StructuredOutputError::InvalidJson)?;
                validator.validate(&value).map_err(|error| {
                    StructuredOutputError::SchemaMismatch {
                        instance_path: error.instance_path().to_string(),
                        schema_path: error.schema_path().to_string(),
                    }
                })?;
                // Decode the original JSON so Serde retains duplicate-field and raw-value semantics.
                Ok(serde_json::from_str(&text).map_err(StructuredOutputError::Decode)?)
            }),
        })
    }
}
