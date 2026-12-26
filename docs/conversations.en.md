# Using Project State Workbench

[简体中文](conversations.md) · [Home](../README.en.md)

You can manage a project in the browser with no AI conversation open. This guide uses the editable local workbench in source version 0.2.0. The Chinese labels match the interface.

## Pick up where you left off

Choose a project under **全域项目** (All projects). If it is missing, select **打开文件夹** (Open folder). Check the folder, data source and project ID before creating a project you expected to find.

Start with the handoff in **项目总览** (Overview). Check **任务看板** for unfinished tasks, **讨论与决定** for past decisions, **对话与资料** for contributions and references, and **历史记录** for changes.

## Start with a figure from a paper

A researcher reproducing Figure 3 from the published data finds that the first curve matches, but the second peaks too low. The cause remains open.

Under **对话与资料 → 记录贡献**, enter “Figure 3 discrepancy.” Describe the lower peak and list normalization as a hypothesis to test. Reference the paper, raw data and plotting script. Select **保存贡献** and search for “Figure 3.”

## Turn the hypothesis into a task

Open **任务看板 → 新增任务** or choose **新增第一项任务** on an empty board. Hold the data and other plotting parameters fixed. Compare scaling each curve by its own maximum with scaling both by a common maximum.

Request both plots, a table of peak values, reproducible commands and an account of any remaining discrepancy. Select **创建任务** and check **项目总览**.

## Continue in another conversation

Under **项目总览 → 更新交接**, record the following and select **保存交接**.

> The dataset version and horizontal axis units match the paper. The script uses a common maximum. Per-curve scaling remains untested.

Enable shared state in a new conversation in the same project folder.

> Read “Figure 3 discrepancy” and the handoff. Run the comparison on a copy of the script, preserve the raw data and report any missing files. Distinguish what the comparison shows from what the paper documents.

After reviewing the results, record the chosen method and rationale under **讨论与决定**. A visual match alone cannot establish which method the authors used.

## Restore an item

Open **整理与回收** inside the project, select the record type and **回收站** (Recycle bin), select the item and choose **恢复** (Restore). For an entire project, use the recycle bin under **全域项目**. Also check **已隐藏** (Hidden) and **已归档** (Archived). Permanently deleted records cannot be restored from the recycle bin.
