---
name: xsauce-gpt
description: Use when the user says "xsauce gpt"
---

# xsauce-gpt

1. Use the current agent and its existing model to do the work. Perform the user-requested number of work rounds, default 5. Respect the current mode. In plan mode, refine the plan without implementing.
2. In each round, work on the original task and validate the current result. Evaluate the preceding review's findings and address valid ones. Do not make unnecessary changes merely to fill rounds.
3. Between rounds only, request a fresh review using GPT 6.1 sol xhigh. Run the command below from the task's working directory. Replace the placeholders with the original task, current artifact or relevant file paths, and validation results. 
4. For N work rounds, run exactly N-1 reviews. Default: 5 work rounds and 4 reviews. Explicit 3 rounds: 3 work rounds and 2 reviews. Explicit 1 round: 1 work round and no review. The final round addresses the last review; do not request a review after it.
5. If the reviewer is unavailable or fails, stop and report the blocker. Do not silently skip reviews or substitute another model or provider.
6. Finish with validation results and unresolved issues.
