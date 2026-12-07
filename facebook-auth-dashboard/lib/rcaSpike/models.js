// Open-weight models the lab may use (fixed list: the person cannot pick an arbitrary, expensive one). USD per 1M tokens.
export const MODELS = [
  { id: "qwen/qwen3-235b-a22b-2507", label: "Qwen3 235B (tested, 0.6 cent per question)", in: 0.14, out: 0.8, tested: true },
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash (cheapest strong one)", in: 0.05, out: 0.48 },
  { id: "z-ai/glm-5.3", label: "GLM 5.3", in: 0.07, out: 1.4 },
  { id: "openai/gpt-oss-120b", label: "gpt-oss 120B", in: 0.09, out: 0.36 },
  { id: "moonshotai/kimi-k3.1-pro", label: "Kimi K3.1 Pro (premium reference, about 6 cents per question)", in: 0.253, out: 8.1 },
];

