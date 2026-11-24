use anyhow::{Context, Result};
use beat_this::{Model, Runtime, Tensor};
use rten::{Model as Graph, NodeId, RunOptions, ThreadPool, ValueView};
use rten_tensor::Layout;
use std::{collections::HashMap, path::Path, sync::Arc};

pub(super) struct ThreadedRuntime(pub Option<Arc<ThreadPool>>);

pub(super) struct ThreadedModel {
    graph: Graph,
    outputs: Vec<(NodeId, String)>,
    pool: Option<Arc<ThreadPool>>,
}

impl Runtime for ThreadedRuntime {
    type Model = ThreadedModel;

    fn load_model(&self, path: &Path) -> Result<ThreadedModel> {
        let graph = Graph::load_file(path)?;
        let outputs = graph
            .output_ids()
            .iter()
            .map(|&id| {
                let info = graph.node_info(id).context("Beat This! output missing")?;
                Ok((
                    id,
                    info.name()
                        .context("Beat This! output name missing")?
                        .to_owned(),
                ))
            })
            .collect::<Result<_>>()?;
        Ok(ThreadedModel {
            graph,
            outputs,
            pool: self.0.clone(),
        })
    }
}

impl Model for ThreadedModel {
    fn run(&mut self, inputs: &[(&str, &Tensor)]) -> Result<HashMap<String, Tensor>> {
        let inputs = inputs
            .iter()
            .map(|(name, tensor)| {
                let id = self
                    .graph
                    .node_id(name)
                    .context("Beat This! input missing")?;
                let view = ValueView::from_shape(tensor.shape.as_slice(), tensor.data.as_slice())?;
                Ok((id, view.into()))
            })
            .collect::<Result<_>>()?;
        let outputs: Vec<_> = self.outputs.iter().map(|(id, _)| *id).collect();
        let options = self
            .pool
            .clone()
            .map(|pool| RunOptions::default().with_thread_pool(Some(pool)));
        let values = self.graph.run(inputs, &outputs, options)?;
        self.outputs
            .iter()
            .zip(values)
            .map(|((_, name), value)| {
                let tensor = value
                    .into_tensor::<f32>()
                    .context("Beat This! output is not f32")?;
                Ok((
                    name.clone(),
                    Tensor {
                        shape: tensor.shape().to_vec(),
                        data: tensor.into_data(),
                    },
                ))
            })
            .collect()
    }
}
