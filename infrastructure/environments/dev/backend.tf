# Points OpenTofu at the S3 bucket + DynamoDB table created by ../../bootstrap.
# Run `tofu apply` in ../../bootstrap FIRST, then come back here.
terraform {
  backend "s3" {
    bucket         = "construct-tofu-state-sandbox"
    key            = "construct/dev/terraform.tfstate"
    region         = "us-east-2"
    dynamodb_table = "construct-tofu-locks-sandbox"
    encrypt        = true
  }
}
